/** Seed only the independent module. Does not create personnel, activate jobs or send messages. */
import {createDb,owBootstrapOwner,owImportSeed} from '../packages/db/src/index.js';
import {TemplateData,workDay} from '../apps/server/src/orchids-work-schema.js';
import seed from '../apps/server/src/orchids-work-seed.json' with {type:'json'};
const workspaceId=process.argv[process.argv.indexOf('--workspace')+1];
if(!process.argv.includes('--workspace')||!workspaceId||!/^[0-9a-f-]{36}$/i.test(workspaceId))throw new Error('Usage: tsx scripts/seed-orchids-work.ts --workspace <workspace UUID>');
if(!process.env.DATABASE_URL)throw new Error('DATABASE_URL required; never print its value.');
const dbh=createDb(process.env.DATABASE_URL);
try{const ctx=await owBootstrapOwner(dbh.db,workspaceId);const result=await owImportSeed(dbh.db,ctx,seed.branches,seed.templates.map(t=>TemplateData.parse(t)),workDay());console.log(JSON.stringify({...result,source_sha256:seed.source_sha256,personnel_created:0,reminders_activated:false}));}
finally{await dbh.close();}
