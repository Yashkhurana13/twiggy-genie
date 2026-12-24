process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://twiggy@127.0.0.1:5433/twiggy_test';
if (!new URL(process.env.DATABASE_URL).pathname.endsWith('_test')) {
  throw new Error('Integration tests require a database name ending in _test.');
}
