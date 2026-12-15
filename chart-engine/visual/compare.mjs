// `npm run visual:compare -- <git ref>`: the same gestures on the demo at <ref> and on the working
// tree; lists the steps whose pixels differ. For a refactor the list must be empty; for a change to
// what is drawn it shows where. Exit code 1 when anything differs.
import { buildRef, buildWorkingTree } from './build.mjs';
import { gestures } from './gestures.mjs';

const ref = process.argv[2] ?? 'origin/main';
const before = await gestures(buildRef(ref));
const after = await gestures(buildWorkingTree());
const changed = after.steps.filter(
  (step, i) => before.steps[i]?.label !== step.label || before.steps[i].hash !== step.hash,
);
for (const e of after.errors) console.log('page error:', e);
if (!changed.length && before.steps.length === after.steps.length) {
  console.log(`Pixels identical to ${ref} after all ${after.steps.length} steps.`);
  process.exit(after.errors.length ? 1 : 0);
}
console.log(`Pixels differ from ${ref} after ${changed.length} of ${after.steps.length} steps:`);
for (const step of changed) console.log(' -', step.label);
process.exit(1);
