// How the test scripts count their checks: one PASS or FAIL line each, and a
// summary at the end.

/**
 * A run's checks. `title` heads a failed check in the run's summary on GitHub.
 */
export function checks(title) {
  let passed = 0;
  let failed = 0;
  const check = (name, pass, detail = '') => {
    if (pass) passed += 1;
    else failed += 1;
    const line = `${name}${detail ? ` — ${detail}` : ''}`;
    console.log(`${pass ? 'PASS' : 'FAIL'}  ${line}`);
    // On GitHub, a failed check is also named in the run's summary
    if (!pass && process.env.GITHUB_ACTIONS) {
      console.log(`::error title=${title}::${line.replace(/%/g, '%25').replace(/\r?\n/g, '%0A')}`);
    }
  };
  return {
    check,
    /** Checks that need nothing from the others: if one throws, that fails and the next section still runs. */
    section: async (name, run) => {
      try {
        await run();
      } catch (err) {
        check(`“${name}” ran to its end`, false, err?.stack ?? String(err));
      }
    },
    /** Print how many passed; the exit code for the run. */
    summary: () => {
      console.log(`\n${passed}/${passed + failed} passed`);
      return failed > 0 ? 1 : 0;
    },
  };
}
