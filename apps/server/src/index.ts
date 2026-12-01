import { createCompanionServer } from './app.js';
import { loadServerConfig } from './config.js';

async function main() {
  const config = loadServerConfig(process.env);
  const runtime = await createCompanionServer({ config, logger: true });

  await runtime.app.listen({ host: config.host, port: config.port });
  runtime.app.log.info(
    `AI Companion CS ready on http://${config.host}:${config.port} (db=${runtime.db.driver}, llm=${config.llm.apiKey ? config.llm.model : 'offline-preview'})`
  );

  const shutdown = async () => {
    await runtime.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
