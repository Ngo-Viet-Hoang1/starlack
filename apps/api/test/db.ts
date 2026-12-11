import { PrismaService } from '../src/prisma/prisma.service.js';

export async function truncateAll(prisma: PrismaService): Promise<void> {
  const rows = await prisma.$queryRaw<{ current_database: string }[]>`
    SELECT current_database()
  `;

  const database = rows[0]?.current_database;

  if (!database?.endsWith('_test')) {
    throw new Error(`Refusing to truncate "${database}": not a test database`);
  }

  const rows2 = await prisma.$queryRaw<{ stmt: string | null }[]>`
    SELECT
      CASE
        WHEN COUNT(*) = 0 THEN NULL
        ELSE
          'TRUNCATE TABLE ' ||
          string_agg(format('%I.%I', schemaname, tablename), ', ') ||
          ' RESTART IDENTITY CASCADE'
      END AS stmt
    FROM pg_tables
    WHERE schemaname = 'public'
      AND tablename <> '_prisma_migrations'
  `;

  const stmt = rows2[0]?.stmt;

  if (stmt) {
    await prisma.$executeRawUnsafe(stmt);
  }
}
