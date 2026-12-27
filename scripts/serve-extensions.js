// Serves the Napture Extension Shop locally, using the real shop server so the
// public pages, /publish and /admin behave like production:
//
//   npm run extensions            -> http://127.0.0.1:8791/
//   npm run extensions -- 9000    -> http://127.0.0.1:9000/
//
// ExtensionShop/.env is loaded when it exists (SETUP_TOKEN, Turnstile, limits).
// Local data goes to ExtensionShop/data unless DATA_DIR is set.
const path = require('path');

const shopDir = path.join(__dirname, '..', 'ExtensionShop');
const { loadConfig, loadEnvFile } = require(path.join(shopDir, 'lib', 'config'));
const { createExtensionShopServer } = require(path.join(shopDir, 'server'));

const env = { ...process.env };
loadEnvFile(path.join(shopDir, '.env'), env);

const rawPort = process.argv[2] || env.PORT || 8791;
const port = Number(rawPort);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`Invalid port: ${rawPort}`);
  process.exit(1);
}

env.HOST = env.HOST || '127.0.0.1';
env.PORT = String(port);
// Links and install URLs point at the local server unless SITE_URL is set.
env.SITE_URL = env.SITE_URL || `http://${env.HOST}:${port}`;

const config = loadConfig(env);
const server = createExtensionShopServer({ config });

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${port} is already in use. Try: npm run extensions -- ${port + 1}`);
  } else {
    console.error(err.message);
  }
  process.exit(1);
});

server.listen(config.port, config.host, () => {
  console.log(`Napture Extension Shop: http://${config.host}:${config.port}/`);
  console.log(`Data: ${config.dataDir}`);
  console.log(`Setup token: ${config.setupToken ? 'set' : 'not set'} | Turnstile: ${config.turnstileEnabled ? 'on' : 'off'}`);
  if (!config.setupToken) {
    console.log('Set SETUP_TOKEN in ExtensionShop/.env to create the first admin account at /admin.');
  }
  console.log('Press Ctrl+C to stop.');
});

const shutdown = () => {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
