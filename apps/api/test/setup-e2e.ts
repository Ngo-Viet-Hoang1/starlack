import 'dotenv/config';

const base = process.env.DATABASE_URL;
if (!base)
  throw new Error('DATABASE_URL is not set. Copy .env.example to .env first.');

process.env.DATABASE_URL = base.replace(/\/[^/?]+(\?.*)?$/, '/starlack_test$1');
