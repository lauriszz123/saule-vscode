// Starts a real VS Code with this extension loaded and runs `suite/` inside
// it. Run with `npm run test:editor`.
//
// The unit tests (`npm test`) cover what can be decided from text alone: the
// grammar, the indent model, where the toolchain is. This covers the rest:
// that the extension activates, starts `saule-lsp`, and that everything the
// README promises (diagnostics, hover, completion, navigation, formatting,
// indentation while typing, the run commands) happens in an editor.
//
// It needs the Saule toolchain installed, as a user of the extension would
// have it: `saule-lsp` and `saule` on `PATH` or in `~/.saule/bin`, or named
// by `SAULE_LSP_PATH` / `SAULE_PATH`. The first run downloads VS Code into
// `.vscode-test/`. On Linux it needs a display; under a bare terminal use
// `xvfb-run -a npm run test:editor`.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";

import { runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  const extensionDevelopmentPath = path.resolve(__dirname, "..", "..");
  const extensionTestsPath = path.resolve(__dirname, "suite", "index");

  // A copy of the project the tests edit, so nothing in the repository is
  // touched, and a profile of its own, so no setting of the person running
  // this is read or changed.
  //
  // Under the temporary directory's real path. On macOS that directory is
  // under `/var`, a symlink to `/private/var`, and VS Code does not reload
  // an open document that changes on disk when it was opened through a
  // symlink. The test of a change on disk then saw the editor's old text
  // and failed (saule#129).
  const scratch = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "saule-vscode-"));
  const workspace = path.join(scratch, "workspace");
  fs.cpSync(
    path.join(extensionDevelopmentPath, "test", "fixtures", "workspace"),
    workspace,
    { recursive: true },
  );

  try {
    await runTests({
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: [
        workspace,
        "--disable-extensions",
        "--disable-workspace-trust",
        "--skip-welcome",
        "--skip-release-notes",
        `--user-data-dir=${path.join(scratch, "user-data")}`,
      ],
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
