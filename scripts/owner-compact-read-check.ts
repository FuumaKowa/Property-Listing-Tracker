import assert from 'node:assert/strict';
import {PGlite} from '@electric-sql/pglite';
import {handleOwnerListings} from '../functions/api/_owner-listings';
import {ownerColumns,type OwnerListingDb} from '../src/db/ownerListings';
const pg=new PGlite();let role='admin',authenticated=true,queries=0;
const db:OwnerListingDb={query:async(sql,params)=>{queries++;return (await pg.query<Record<string,unknown>>(sql,params)).rows}};
const services={authenticate:async()=>authenticated?{id:5,username:'fixture',displayName:'Fixture',role:role as 'admin'}:null,connect:()=>db};
const get=(id?:string,action?:string)=>handleOwnerListings({env:{DATABASE_URL:'fixture-only'},request:new Request('https://test/api/owner-listings'),params:id?{id}:undefined,action},services);
const normalize=(raw:unknown)=>{const s=String(raw??'').trim();if(!/^\+?[\d\s().-]+$/.test(s))return null;let n=s.replace(/\D/g,'');if(n.startsWith('0'))n='60'+n.slice(1);return /^601\d{8,9}$/.test(n)?n:null};
try{
 await pg.exec(`CREATE TABLE owner_listings(id integer PRIMARY KEY,owner_name text,no_tel text,property_name text,property_link text,property_type text,property_price numeric(18,2),status text,transaction_type text,location text,version integer,created_at timestamp,assigned_agent_id integer,assigned_agent_name text,assigned_at timestamptz,last_agent_activity_at timestamptz,seeding_status text);
 SET TIME ZONE 'Asia/Kuala_Lumpur';
 INSERT INTO owner_listings SELECT 10000+n,'Owner '||n,'012'||lpad(n::text,7,'0'),'A detailed property description '||n,'https://www.mudah.my/house-'||(100000000+n)||'.htm','land',1234567890123456.78,'Unlisted','sale','Selangor',2,timestamp '2026-11-20 03:04:05.123456',CASE WHEN n%2=0 THEN 5 ELSE 9 END,'Agent',timestamptz '2026-11-20 12:34:56.987654+08',NULL,CASE WHEN n%4=0 THEN 'Contacted' WHEN n%4=1 THEN 'Invalid link' ELSE NULL END FROM generate_series(1,4000) n;
 INSERT INTO owner_listings SELECT id-10000,owner_name,CASE id WHEN 10001 THEN '+60 12-000 0004' WHEN 10002 THEN '60120000004' WHEN 10003 THEN '0120000004' ELSE 'Chat' END,property_name,property_link,property_type,property_price,status,transaction_type,location,version,created_at,assigned_agent_id,assigned_agent_name,assigned_at,last_agent_activity_at,'Contacted' FROM owner_listings WHERE id BETWEEN 10001 AND 10004;
 INSERT INTO owner_listings VALUES(3331,'demo','011556115156','test','','pending',NULL,'Listed','rent','seksyen 13',1,timestamp '2026-10-22 08:54:52.708',NULL,NULL,NULL,NULL,'Contacted');
 INSERT INTO owner_listings SELECT 3332,owner_name,E'\\t+60\\u00a012-000\\u202f0004\\n',property_name,property_link,property_type,property_price,status,transaction_type,location,version,created_at,assigned_agent_id,assigned_agent_name,assigned_at,last_agent_activity_at,'Contacted' FROM owner_listings WHERE id=10001;`);
 authenticated=false;assert.equal((await get(undefined,'contact-history')).status,401);assert.equal((await get('10001')).status,401);assert.equal(queries,0);authenticated=true;
 let fullBytes=0,historyBytes=0,singleBytes=0;
 for(const r of ['admin','super_admin','user','agent']){
  role=r;const expected=JSON.parse(JSON.stringify(await db.query(`SELECT ${ownerColumns} FROM owner_listings ${r==='agent'?'WHERE assigned_agent_id=$1':''} ORDER BY id`,r==='agent'?[5]:[])));
  const response=await get(undefined,'contact-history');assert.equal(response.status,200);
  const text=await response.text(),history=JSON.parse(text);assert.deepEqual(Object.keys(history).sort(),['data','success']);assert.equal(history.data.complete,true);
  assert.deepEqual(history.data.blocked_phones,[...new Set(expected.filter((o:any)=>normalize(o.noTel)&&o.seedingStatus!==null&&o.seedingStatus!=='Invalid link').map((o:any)=>normalize(o.noTel)))].sort());
  assert.deepEqual(history.data.invalid_rows,expected.filter((o:any)=>!normalize(o.noTel)),'Malformed phone rows retain complete identity; never silently discarded');
  const single=await get('10002');assert.equal(single.status,200);assert.deepEqual((await single.json()).data,[expected.find((o:any)=>o.id===10002)]);
  if(r==='agent')assert.equal((await get('10001')).status,404,'Agent cannot read another agent owner');
  if(r==='admin'){historyBytes=Buffer.byteLength(text);fullBytes=Buffer.byteLength(await (await get()).text());singleBytes=Buffer.byteLength(await (await get('10002')).text());}
 }
 assert.equal((await get('999999')).status,404);assert.equal((await get('0')).status,400);assert.equal((await get('1 OR 1=1')).status,400);
 assert.ok(historyBytes<fullBytes/50,'History should be at least 98% smaller');assert.ok(singleBytes<fullBytes/1000);
 const before=8*fullBytes,after=3*historyBytes+5*singleBytes;
 console.log(JSON.stringify({pass:true,records:4006,full_bytes:fullBytes,history_bytes:historyBytes,single_bytes:singleBytes,estimated_normal_owner_bytes_before:before,estimated_normal_owner_bytes_after:after,reduction_percent:100*(1-after/before)}));
}finally{await pg.close();}
