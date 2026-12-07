// Started by `launch`: the StratCap frontend (Vite dev server) for one run.
// Loopback only, the run's own port, and a dependency cache of its own, so it never collides with the user's dev server.
const path = require('path');
const L = require('./lib');

const run = L.runDir(process.argv[2]);
const state = L.readState(run);

(async () => {
  const { createServer } = require(path.join(L.WORK, 'node_modules', 'vite'));
  const server = await createServer({
    root: L.FRONTEND,
    cacheDir: path.join(run, 'instance', 'vite-cache'),
    clearScreen: false,
    logLevel: 'warn',
    server: { host: '127.0.0.1', port: state.ui.port, strictPort: true },
  });
  await server.listen();
  console.log(`frontend listening on http://127.0.0.1:${state.ui.port} (API at ${process.env.VITE_API_URL})`);
})().catch((error) => {
  console.error('frontend failed to start:', error.message);
  process.exit(1);
});
