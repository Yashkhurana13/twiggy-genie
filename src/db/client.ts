import './env';
import pg, { type PoolClient } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

type ConnectCallback = (error: Error | undefined, client: PoolClient | undefined, done: (release?: Error | boolean) => void) => void;

class RetryingPool extends pg.Pool {
  override connect(): Promise<PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<PoolClient> | void {
    const connect = async () => {
      try {
        return await super.connect();
      } catch {
        // Retry connection acquisition only: replaying a query could duplicate a write.
        return await super.connect();
      }
    };
    if (!callback) return connect();
    void connect().then(
      (client) => callback(undefined, client, client.release.bind(client)),
      (error: Error) => callback(error, undefined, () => {}),
    );
  }
}

export const pool = new RetryingPool({
  connectionString: process.env.DATABASE_URL || 'postgres://twiggy@127.0.0.1:5433/twiggy',
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  max: 5,
});
pool.on('error', () => { console.error('An idle database connection closed.'); });
export const db = drizzle(pool, { schema });
export type Db = typeof db;
export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
