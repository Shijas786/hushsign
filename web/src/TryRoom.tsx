import { useEffect, useRef, useState } from 'react';
import { isAddressEqual } from 'viem';
import { Check, Feather, Stamp, X } from 'lucide-react';
import { inviteSigner } from './core/net';
import { slipStatus } from './core/room';
import type { RoomModel } from './RoomPage';
import { Act, Problem, Transit } from './ui';
import './try.css';

const steps = [
  { key: 'join', label: 'You join the room', doing: 'Sending your name through Nym…' },
  { key: 'signer', label: 'Our signer joins', doing: 'Waiting for our signer…' },
  { key: 'gas', label: 'You get test BNB for gas', doing: 'Waiting for test BNB…' },
  { key: 'safe', label: 'You create a 2 of 2 Safe', doing: 'Creating the Safe through Nym…' },
  { key: 'fund', label: 'Our signer funds the Safe', doing: 'Waiting for the Safe balance…' },
  { key: 'slip', label: 'Your payment slip is written', doing: 'Sealing the slip…' },
] as const;
const WAIT = 90_000;

const until = async (ready: () => boolean | Promise<boolean>, live: () => boolean) => {
  for (const end = Date.now() + WAIT; live(); await new Promise((r) => setTimeout(r, 1500))) {
    if (await ready()) return;
    if (Date.now() > end) throw new Error('Our signer isn’t answering. Try again in a few minutes.');
  }
};

/** Prepares a real room with our own second signer, so one visitor can sign and send a payment. */
export function TryRoom({r, secret}: {r: RoomModel; secret: string}) {
  const now = useRef(r);
  now.current = r;
  const [gas, setGas] = useState(false);
  const [stage, setStage] = useState('');
  const [problem, setProblem] = useState('');
  const [attempt, setAttempt] = useState(0);
  const me = r.account.address;
  const { members, slips } = r.room;
  const signer = members.find((m) => !isAddressEqual(m.address, me));
  const slip = slips[slips.length - 1];
  const status = slip && r.safe && slipStatus(slip, r.safe, slips);
  const paid = status?.state === 'paid';
  const step = slip ? undefined
    : !members.some((m) => isAddressEqual(m.address, me)) ? 'join'
    : !signer ? 'signer'
    : !r.address ? (gas ? 'safe' : 'gas')
    : !r.safe?.balance ? 'fund' : 'slip';

  const write = (say: (text: string) => void) =>
    now.current.propose(signer!.address, now.current.safe!.balance, 'My first private approval', say);

  useEffect(() => {
    if (!paid) inviteSigner(secret).catch((e: Error) => setProblem(e.message));
  }, [secret, attempt, paid]);

  useEffect(() => {
    if (!step) return;
    let live = true;
    const alive = () => live;
    const say = (text: string) => { if (live) setStage(text); };
    const run = {
      join: () => now.current.join('Visitor', say),
      signer: () => until(() => false, alive),
      gas: async () => {
        await until(async () => (await now.current.myBalance()) > 0n, alive);
        if (live) setGas(true);
      },
      safe: () => now.current.createSafe(2, say),
      fund: () => until(async () => { await now.current.refresh(); return Boolean(now.current.safe?.balance); }, alive),
      slip: () => write(say),
    }[step];
    setStage('');
    setProblem('');
    run().catch((e: Error) => { if (live) setProblem(e.message); });
    return () => { live = false; };
    // One run per step; the latest room is read through the ref.
  }, [step, attempt]);

  if (status?.state === 'refused') return <div className="guide">
    <X />You refused this slip, so it can’t be sent.
    <Act id="rewrite" secondary busy="Sealing the slip…" run={write}>Write it again</Act>
  </div>;
  if (slip) {
    const signed = status?.valid.some((s) => s.by === me);
    return <p className="guide" role="status">
      {paid ? <><Stamp />Paid on BNB Chain. You and our automated signer approved it, and the chain never saw your IP address. <a href="#/">Open a room with your team</a></>
        : status?.state === 'ready' ? <><Feather />Our automated signer approved. Send the payment to BNB Chain.</>
        : signed ? <><Check />You signed. Our signer checks the slip next.</>
        : <><Feather />Your turn. Check the slip, then sign it.</>}
    </p>;
  }
  const at = steps.findIndex((s) => s.key === step);
  return <section className="paper form try">
    <h2>Setting up your payment</h2>
    <p>You’ll approve a real payment on BSC testnet with our automated second signer. This takes about a minute, with no wallet to install.</p>
    <ol>{steps.map((s, i) => <li key={s.key} data-state={i < at ? 'done' : i === at ? 'now' : 'next'}>
      <i>{i < at ? <Check /> : i + 1}</i>
      <div><b>{s.label}</b>{i === at && !problem && <Transit stage={stage || s.doing} />}</div>
    </li>)}</ol>
    {problem && <><Problem message={problem} /><button className="secondary" onClick={() => setAttempt(attempt + 1)}>Try again</button></>}
    <p className="hint">Our signer holds this room’s key, so it can read this room. Rooms you open with your team stay sealed to us.</p>
  </section>;
}
