import { createHash,randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { dmList,dmSave,dmAction,dmPutMedia,dmGetMedia,dmReport,type Db } from '@penai/db';
import { dmParse,type DmKind } from './dlog-marketing-policy.js';
import { dlogMarketingHtml } from './dlog-marketing-ui.js';
export function registerDlogMarketing(app:FastifyInstance,db:Db){
 app.get('/dlog',async(_req,reply)=>reply.header('cache-control','no-store').type('text/html').send(dlogMarketingHtml));
 app.register(async mod=>{
  mod.addHook('preHandler',async(req,reply)=>{if(req.authInfo?.kind!=='web'||req.authCtx.role!=='ws_admin')return reply.code(403).send({error:'DLOG_ACCESS_DENIED'});});
  mod.setErrorHandler((e,_req,reply)=>{const message=(e as Error).message;return reply.code(message.includes('ACCESS_DENIED')?403:message.includes('CONFLICT')?409:400).send({error:message.startsWith('DLOG_')||e instanceof z.ZodError?message:'DLOG_REQUEST_FAILED'});});
  const id=(p:unknown)=>z.object({id:z.uuid()}).parse(p).id;
  const kind=(p:unknown)=>z.object({kind:z.enum(['asset','radar','lead','post','ad'])}).parse(p).kind;
  mod.get('/v1/dlog/report',req=>dmReport(db,req.authCtx));
  mod.get('/v1/dlog/items/:kind',req=>{const q=z.object({after:z.uuid().optional()}).strict().parse(req.query);return dmList(db,req.authCtx,kind(req.params),q.after);});
  for(const method of ['POST','PUT'] as const)mod.route({method,url:'/v1/dlog/items/:kind'+(method==='PUT'?'/:id':''),handler:req=>{
   const b=z.object({data:z.unknown(),revision:z.number().int().min(0).optional()}).strict().parse(req.body);const k=kind(req.params) as DmKind;const d=dmParse(k,b.data);
   const key=k==='radar'?String(d.url):k==='asset'?String(d.media_id):method==='PUT'?id(req.params):randomUUID();
   return dmSave(db,req.authCtx,k,d,key,method==='PUT'?id(req.params):undefined,b.revision);
  }});
  mod.post('/v1/dlog/actions/:id',req=>{const b=z.object({revision:z.number().int().min(0),action:z.enum(['approve','skip','manual','published','failed','unknown']),result:z.string().max(3000).optional()}).strict().parse(req.body);
   if(b.action==='published'){const u=new URL(b.result??'');if(u.protocol!=='https:'||!['facebook.com','www.facebook.com','m.facebook.com','zalo.me'].includes(u.hostname))throw new Error('DLOG_POST_URL_REQUIRED');}
   return dmAction(db,req.authCtx,id(req.params),b.revision,b.action,b.result);
  });
  mod.post('/v1/dlog/media',{bodyLimit:17*1024*1024},async req=>{
   const b=z.object({mime:z.enum(['image/jpeg','image/png','image/webp','video/mp4']),base64:z.string().max(16*1024*1024).regex(/^[A-Za-z0-9+/]+={0,2}$/)}).strict().parse(req.body);
   const bytes=Buffer.from(b.base64,'base64');if(!bytes.length||bytes.length>12*1024*1024)throw new Error('DLOG_MEDIA_MAX_12MB');
   const valid=b.mime==='image/jpeg'?bytes[0]===255&&bytes[1]===216&&bytes[2]===255:b.mime==='image/png'?bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):b.mime==='image/webp'?bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP':bytes.toString('ascii',4,8)==='ftyp';
   if(!valid)throw new Error('DLOG_MEDIA_INVALID');return dmPutMedia(db,req.authCtx,b.mime,bytes,createHash('sha256').update(bytes).digest('hex'));
  });
  mod.get('/v1/dlog/media/:id',async(req,reply)=>{const m=await dmGetMedia(db,req.authCtx,id(req.params));if(!m)return reply.code(404).send({error:'DLOG_MEDIA_NOT_FOUND'});return reply.headers({'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; sandbox"}).type(String(m.mime)).send(m.bytes);});
 });
}
