#!/usr/bin/env node
import { createApp } from './http/app.js';
import { migrate } from './db/index.js';
import { providerName, modelName } from './agent/providers.js';

const PORT = Number(process.env.PORT || 3000);

await migrate();

const app = createApp();
const server = app.listen(PORT, () => {
  console.log(`Twiggy Genie listening on http://localhost:${PORT}  (model: ${providerName()}/${modelName()})`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
