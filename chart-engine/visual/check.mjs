// `npm run test:visual`: the gestures must act on the chart the way they should, with no page error,
// and panning must stay within a frame-time budget. Needs no stored pictures: every rule compares
// frames of this run with each other.
import { buildWorkingTree } from './build.mjs';
import { benchmark, gestures } from './gestures.mjs';

/** Frame CPU p95 while panning 100 000 bars, ms. Software GL on a shared runner: this catches a frame that got several times slower, not a few percent. */
const CPU_P95_BUDGET_MS = Number(process.env.CHART_CPU_P95_BUDGET_MS ?? 8);

const dist = buildWorkingTree();
const { steps, errors } = await gestures(dist);
const failures = errors.map((e) => `page error: ${e}`);
const hash = (label) => {
  const step = steps.find((s) => s.label === label);
  if (!step) failures.push(`missing step: ${label}`);
  return step?.hash;
};
const same = (a, b, why) => {
  if (hash(a) !== hash(b)) failures.push(`"${a}" and "${b}" differ: ${why}`);
};

// Steps that must leave the picture as it was.
same('sideways wheel', 'shift wheel: nothing', 'Shift+wheel belongs to the page');
same(
  'double click the time axis (back to latest)',
  'pointer away, again',
  'a click changes nothing once the pointer has left',
);
same(
  'held finger moves the crosshair',
  'finger lifted: crosshair stays',
  'the long-press crosshair stays after the finger lifts',
);
same('finger pan', 'tap: crosshair gone', 'a tap puts the crosshair away and does nothing else');
same('pinch in', 'fingers lifted one by one', 'the finger left after a pinch does not pan');
same('heat map, one texture', 'heat map in tiles', 'a heat map drawn in tiles looks the same as in one texture');
same(
  'heat map ring, appended',
  'heat map ring, set whole',
  'columns appended to the ring draw as the same grid set whole',
);
same('heat map ring, set whole', 'time gaps cleared', 'clearing the time gaps restores the continuous axis');
same(
  'rebuilt with a context of its own',
  'rebuilt with a shared context',
  'a chart draws the same through a shared context',
);
same(
  'rebuilt with a shared context',
  'shared with a second, larger chart',
  'another chart on the shared context changes nothing',
);
// Every other step must change it.
const still = new Set([
  'shift wheel: nothing',
  'pointer away, again',
  'finger lifted: crosshair stays',
  'tap: crosshair gone',
  'fingers lifted one by one',
  'heat map, one texture',
  'heat map in tiles',
  'heat map ring, set whole',
  'rebuilt with a shared context',
  'shared with a second, larger chart',
]);
steps.forEach((step, i) => {
  if (i > 0 && !still.has(step.label) && step.hash === steps[i - 1].hash)
    failures.push(`"${step.label}" changed nothing`);
});

for (const step of steps) console.log(step.hash, step.label);
const bench = await benchmark(dist);
failures.push(...bench.errors.map((e) => `page error (benchmark): ${e}`));
console.log('pan benchmark', JSON.stringify(bench.result));
if (!(Number(bench.result.cpuP95) <= CPU_P95_BUDGET_MS))
  failures.push(`frame CPU p95 ${bench.result.cpuP95} ms is over the ${CPU_P95_BUDGET_MS} ms budget`);

if (failures.length) {
  console.error(`\n${failures.length} failure(s):`);
  for (const f of failures) console.error(' -', f);
  process.exit(1);
}
console.log(`\n${steps.length} gesture steps and the pan benchmark passed`);
