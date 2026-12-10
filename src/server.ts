import { createApp } from './app';
import { env } from './config/env';
import { connectDatabase } from './config/database';
import { logger } from './utils/logger';

async function bootstrap() {
  await connectDatabase();
  const app = createApp();

  app.listen(env.PORT, () => {
    logger.info(`Alexandria Server listening on port ${env.PORT} (${env.NODE_ENV})`);
    logger.info(`Base API URL: http://localhost:${env.PORT}/v1`);
  });
}

if (process.env.NODE_ENV !== 'test') {
  bootstrap().catch((err) => {
    logger.error('Failed to start Alexandria server', err);
    process.exit(1);
  });
}

