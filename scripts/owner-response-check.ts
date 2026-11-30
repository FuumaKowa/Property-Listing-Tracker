import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { handleOwnerListings } from '../functions/api/_owner-listings';
import { ownerColumns, type OwnerListingDb } from '../src/db/ownerListings';

// Synthetic, isolated PostgreSQL fixture: never connects to a configured database.
const pg = new PGlite();
let queries = 0;
const db: OwnerListingDb = {query: async (sql, params) => {
  queries++;
  return (await pg.query<Record<string, unknown>>(sql, params)).rows;
}};
let role = 'admin';
let authenticated = true;
const services = {
  authenticate: async () => authenticated ? {id: 5, username: 'test', displayName: 'Test', role: role as 'admin'} : null,
  connect: () => db,
};
const get = () => handleOwnerListings({env: {DATABASE_URL: 'fixture-only'}, request: new Request('https://test/api/owner-listings')}, services);
try {
  await pg.exec(`CREATE TABLE owner_listings (
    id integer PRIMARY KEY,owner_name text,no_tel text,property_name text,property_link text,
    property_type text,property_price numeric(18,2),status text,transaction_type text,location text,
    version integer,created_at timestamp,assigned_agent_id integer,assigned_agent_name text,
    assigned_at timestamptz,last_agent_activity_at timestamptz,seeding_status text);
    SET TIME ZONE 'Asia/Kuala_Lumpur';`);
  authenticated = false;
  assert.equal((await get()).status,401);
  assert.equal(queries,0);
  authenticated = true;
  assert.deepEqual(await (await get()).json(),{success:true,data:[]});
  await pg.exec(`INSERT INTO owner_listings SELECT n,'Owner '||n,'010000'||n,
    'Property '||n||' — 土地','https://example.test/'||n,'land',1234567890123456.78,
    CASE WHEN n%2=0 THEN 'Unlisted' ELSE 'Contacted' END,
    CASE WHEN n%3=0 THEN 'lease' ELSE 'sale' END,'Selangor',2,
    timestamp '2026-11-20 03:04:05.123456',CASE WHEN n%2=0 THEN 5 ELSE 9 END,'Agent',
    CASE WHEN n%3=0 THEN NULL ELSE timestamptz '2026-11-20 12:34:56.987654+08' END,
    CASE WHEN n%4=0 THEN timestamptz '2026-11-21 01:02:03.456789+00' ELSE NULL END,NULL
    FROM generate_series(1,4000) n;`);
  for (const currentRole of ['admin','super_admin','user','agent']) {
    role = currentRole;
    const expected = JSON.parse(JSON.stringify({success:true,data:await db.query(
      `SELECT ${ownerColumns} FROM owner_listings ${role==='agent'?'WHERE assigned_agent_id=$1':''} ORDER BY id`,role==='agent'?[5]:[])}));
    const response = await get();
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type')||'',/application\/json/);
    assert.deepEqual(await response.json(),expected,`${role}: all fields, dates, nulls, order, precision and permissions unchanged`);
  }
  // Production must retrieve one text cell, rather than decoding thousands of rows in the Worker.
  let captured = '';
  const raw = '{"success":true,"data":[]}';
  const response = await handleOwnerListings({env:{DATABASE_URL:'fixture-only'},request:new Request('https://test/api/owner-listings')}, {
    ...services,connect:()=>({query:async sql=>{captured=sql;return [{payload:raw}];}}),
  });
  assert.match(captured,/json_agg/);
  assert.equal(await response.text(),raw,'Already-serialized response must not be JSON-stringified again');
  console.log('PASS owner response: 4,000 complete rows, dates, nulls, exact prices, ordering, auth and agent filtering; one serialized text cell');
} finally {await pg.close();}
