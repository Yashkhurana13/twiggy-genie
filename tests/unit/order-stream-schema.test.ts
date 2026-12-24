import { expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';
import * as schema from '@/db/schema';

it('declares stream leases in the migrated schema with expiry lookup and cascading ownership', () => {
  expect(schema.orderStreamLeases).toBeDefined();
  const table = schema.orderStreamLeases;
  const config = getTableConfig(table);
  expect(config.name).toBe('order_stream_leases');
  expect(table.id.primary).toBe(true); expect(table.user_id.notNull).toBe(true);
  expect(table.expires_at.getSQLType()).toBe('timestamp with time zone');
  expect(config.foreignKeys.some(key => key.reference().foreignTable === schema.users && key.onDelete === 'cascade')).toBe(true);
  expect(config.indexes.some(index => index.config.name === 'order_stream_leases_user_expiry_idx')).toBe(true);
});
