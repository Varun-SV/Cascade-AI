import { Check } from 'lucide-react';
import { BETTER_ALONE, BUGS, COMPARED, COMPARED_WITH, tally, type Side } from '../lib/comparison.js';

const README = 'https://github.com/Varun-SV/Cascade-AI#how-cascade-compares-with-a-model-on-its-own';
const SIDES: ReadonlyArray<[Side, string]> = [['cascade', 'Cascade'], ['alone', 'Model alone']];

/**
 * What the extra work of a team is good for, measured: one mark for every run,
 * with what it cost right beside it. A run is told apart by what stands in its
 * mark, a tick or the number of checks it missed, and not by colour.
 *
 * It is not on the front page: the lead is small for what it costs, which takes the README's room to
 * tell. Its tests also hold the README's numbers against the record of the runs.
 */
export default function ComparisonSection({ h2 }: { h2: string }) {
  const [cascade, alone] = [tally('cascade'), tally('alone')];
  const facts: Array<[string, string, string]> = [
    ['Runs with nothing missed', `${cascade.full} of ${cascade.runs}`, `${alone.full} of ${alone.runs}`],
    [`Missed, of ${cascade.checks} checks`, String(cascade.missed), String(alone.missed)],
    ['Cost of a run', `$${cascade.usd.toFixed(2)}`, `$${alone.usd.toFixed(2)}`],
    ['Time of a run', `${cascade.minutes} min`, `${alone.minutes} min`],
  ];
  return (
    <section id="results" className="scroll-mt-20 pt-[88px]" aria-labelledby="results-h">
      <h2 id="results-h" className={h2}>Against one model on its own.</h2>
      <p className="-mt-3 mb-6 max-w-[62ch] text-[14.5px] text-ink-300">
        We gave seven everyday jobs to Cascade and to the same model on its own, three times each, and checked every result against a list neither had seen.
        Cascade missed nothing in {cascade.full} of {cascade.runs} runs, the model alone in {alone.full}. It takes longer and costs more.
      </p>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.55fr)_minmax(0,1fr)]">
        <div className="order-last rounded-2xl bg-card px-4 py-3 sm:px-5 lg:order-first">
          <table className="w-full border-collapse text-left text-[14px]">
            <caption className="sr-only">Three runs of each job, by Cascade and by the model alone, with how many checks each run missed</caption>
            <thead>
              <tr className="text-[12.5px] text-ink-300">
                <th scope="col" className="py-2.5 pr-3 font-medium">Job</th>
                {SIDES.map(([side, name]) => <th key={side} scope="col" className="w-[82px] py-2.5 pl-4 font-medium last:w-[90px] sm:w-[116px] sm:last:w-[116px]">{name}</th>)}
              </tr>
            </thead>
            <tbody>
              {COMPARED.map((one) => (
                <tr key={one.job} className="border-t border-elev/10">
                  <th scope="row" className="py-2.5 pr-3 font-normal text-ink-100">{one.job}</th>
                  {SIDES.map(([side]) => (
                    <td key={side} className="py-2.5 pl-4">
                      <ul className="m-0 flex list-none gap-[3px] p-0 sm:gap-1.5">
                        {one[side].map((missed, i) => <Run key={i} missed={missed} checks={one.checks} />)}
                      </ul>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p aria-hidden="true" className="mb-1 mt-2 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-elev/10 pt-3 text-[12.5px] text-ink-300">
            <span className="flex items-center gap-2"><Mark missed={0} /> Nothing missed</span>
            <span className="flex items-center gap-2"><Mark missed={2} /> That many checks missed</span>
          </p>
        </div>

        <div className="h-fit rounded-2xl bg-card px-5 py-3">
          <table className="w-full border-collapse text-left">
            <caption className="sr-only">All runs together</caption>
            <thead>
              <tr className="text-[12.5px] text-ink-300">
                <td />
                {SIDES.map(([side, name]) => <th key={side} scope="col" className="py-2.5 pl-3 font-medium">{name}</th>)}
              </tr>
            </thead>
            <tbody>
              {facts.map(([what, ours, theirs]) => (
                <tr key={what} className="border-t border-elev/10">
                  <th scope="row" className="py-3 text-[13.5px] font-normal text-ink-300">{what}</th>
                  <td className="whitespace-nowrap py-3 pl-3 text-[18px] font-semibold text-ink-50">{ours}</td>
                  <td className="whitespace-nowrap py-3 pl-3 text-[18px] text-ink-300">{theirs}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <p className="mt-4 max-w-[78ch] text-[14.5px] text-ink-300">
        <b className="font-semibold text-ink-100">Where the model alone did better:</b> {BETTER_ALONE.join(' and ').toLowerCase()}, and single bugs that are described exactly. Of {BUGS.tasks} from SWE-bench Verified, Cascade fixed {BUGS.cascade} and the model alone {BUGS.alone}, for less.
      </p>
      <p className="mt-3 max-w-[78ch] text-[13px] text-ink-300">
        {COMPARED_WITH} on both sides, December 2026. We wrote the jobs ourselves and never used them to tune Cascade.
        {' '}{cascade.runs + alone.runs} runs of {COMPARED.length} jobs are still a small test.{' '}
        <a href={README} target="_blank" rel="noopener noreferrer" className="text-ink-100 underline decoration-elev/30 underline-offset-2 hover:decoration-current">How we measured</a>
      </p>
    </section>
  );
}

function Mark({ missed }: { missed: number }) {
  return (
    <span className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold sm:h-[22px] sm:w-[22px] ${missed ? 'text-ink-100 ring-[1.5px] ring-inset ring-ink-400' : 'bg-t3 text-paper'}`}>
      {missed || <Check size={13} strokeWidth={3} />}
    </span>
  );
}

function Run({ missed, checks }: { missed: number; checks: number }) {
  const said = missed ? `${missed} of ${checks} checks missed` : `All ${checks} checks passed`;
  return <li title={said}><span aria-hidden="true"><Mark missed={missed} /></span><span className="sr-only">{said}</span></li>;
}
