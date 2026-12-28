import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, Mail, X } from 'lucide-react';
import type { Mark, Step } from './core/steps';
import { scan, useNet } from './ui';
import wax from './art/wax.webp';
import './journey.css';

export type Outcome = 'running' | 'done' | 'failed';
const seconds = (ms: number) => `${Math.max(0, Math.round(ms / 1000))}s`;

/** Shows what a slow action has really finished, step by step. */
export function Journey({plan, marks, outcome}: {plan: Step[]; marks: Mark[]; outcome: Outcome}) {
  const { link, retrying } = useNet();
  const [now, setNow] = useState(Date.now);
  const running = outcome === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' }); }, []);
  const began = useRef(Date.now());
  const [joined, setJoined] = useState(link === 'ready' ? 0 : undefined);
  const ready = link === 'ready';
  useEffect(() => { if (ready) setJoined(j => j ?? Date.now() - began.current); }, [ready]);

  const at = marks[marks.length - 1];
  const current = at && plan[at.step];
  const rows = plan.map((step, i) => ({ step, i, mark: marks.find(m => m.step === i) }))
    // A step that was not needed never started, so it is not shown as done.
    .filter(({i, mark}) => mark || i > (at?.step ?? -1) && outcome !== 'done');
  return <div ref={box} className="journey" data-outcome={outcome}>
    <p className="sr" role="status">{!running ? '' : ready ? current?.doing : 'Connecting to Nym'}</p>
    <ol>
      <li data-state={ready ? 'done' : running ? 'now' : 'failed'}>
        <i>{ready ? <Check /> : running ? <Mail /> : <X />}</i>
        <div><b>{ready ? 'Connected to Nym' : running ? 'Connecting to Nym' : 'Nym is not connected'}</b>
          {!ready && running && <small>{retrying ? 'That gateway didn’t answer. Trying another.' : 'This can take up to 40 seconds.'}</small>}</div>
        {ready ? !!joined && <time>{seconds(joined)}</time> : running && <time aria-hidden>{seconds(now - began.current)}</time>}
      </li>
      {rows.map(({step, i, mark}) => {
        const last = i === at?.step;
        const state = !mark || !ready ? 'next' : mark.to && !(last && outcome === 'failed') ? 'done' : outcome === 'failed' ? 'failed' : 'now';
        const slow = state === 'now' && ready && now - mark!.from > 30_000;
        return <li key={step.doing} data-state={state}>
          <i>{state === 'done' ? outcome === 'done' && last ? <img src={wax} alt="" /> : <Check /> : state === 'failed' ? <X /> : state === 'now' ? <Mail /> : null}</i>
          <div><b>{state === 'done' ? step.done : step.doing}</b>
            {state === 'now' && <small>{slow ? 'Taking longer than usual. Still trying through Nym.' : mark!.tx ? 'Sent. Waiting for BNB Chain to confirm it.' : mark!.detail ?? (step.usual && `Usually ${step.usual}`)}</small>}
            {mark?.tx && <a target="_blank" rel="noreferrer" href={scan('tx', mark.tx)}>View transaction <ArrowUpRight size={13}/></a>}</div>
          {mark && ready && <time aria-hidden={state === 'now'}>{seconds((mark.to ?? now) - mark.from)}</time>}
        </li>;
      })}
    </ol>
    {running && <p className="why">Your requests take a longer route through Nym, so our service doesn’t see your IP address.</p>}
  </div>;
}
