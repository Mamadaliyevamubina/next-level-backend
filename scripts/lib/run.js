// Runs a command-line script and prints a readable message when it fails.
export function run(main) {
  main().catch((err) => {
    if (err.code === 'ECONNREFUSED' || err.errors?.some((e) => e.code === 'ECONNREFUSED')) {
      console.error('Could not connect to PostgreSQL: it is not running, or DATABASE_URL in .env points to the wrong host/port.');
    } else {
      console.error(err.message || err.code || err);
    }
    process.exit(1);
  });
}
