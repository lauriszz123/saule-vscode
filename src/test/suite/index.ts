// The tests that run inside VS Code. `run` is what the editor calls.
//
// There is no test framework here on purpose: a list of named functions, run
// one after another in one editor, is all this needs, and it keeps the
// extension's dependencies to what it ships with.

import { tests } from "./editor";
// Registers its tests after the ones in `editor.ts`.
import "./navigation";

export async function run(): Promise<void> {
  const failed: string[] = [];
  for (const { name, body } of tests) {
    const started = Date.now();
    try {
      await body();
      console.log(`ok - ${name} (${Date.now() - started} ms)`);
    } catch (err) {
      failed.push(name);
      const detail = err instanceof Error ? (err.stack ?? err.message) : String(err);
      console.log(`not ok - ${name}\n${detail.replace(/^/gm, "    ")}`);
    }
  }
  console.log(`\n${tests.length - failed.length} of ${tests.length} editor tests passed`);
  if (failed.length > 0) {
    throw new Error(`editor tests failed: ${failed.join("; ")}`);
  }
}
