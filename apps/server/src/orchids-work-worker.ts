import { randomUUID } from 'node:crypto';
import { logger, type WorkspaceContext } from '@penai/shared';
import { owWorkerWorkspaces,owGenerationStart,owGenerateDay,owReminderCandidates,owClaimReminder,owFinishReminder,owReminderStillNeeded,type Db } from '@penai/db';
import { TemplateData,scheduledOn,workDay,workInstant } from './orchids-work-schema.js';
import { sendInbox,isPlatformRejected } from './inbox.js';

export async function owTick(db:Db,dataDir:string,send:typeof sendInbox=sendInbox){
 for(const workspaceId of await owWorkerWorkspaces(db)){
  const ctx:WorkspaceContext={workspaceId,userId:randomUUID(),role:'ws_admin'};
  try{
   const state=await owGenerationStart(db,ctx);if(!state)continue;
   const today=workDay();let day=state.generated_through??state.earliest??today;
   // Bounded catch-up, with durable checkpoint. Includes today's missing assignments.
   for(let i=0;day<=today&&i<32;i++){
    await owGenerateDay(db,ctx,day,(raw,effective)=>{const t=TemplateData.parse(raw);return !t.manual_only&&scheduledOn(t,day,effective)?{start:workInstant(day,t.start_time),due:workInstant(day,t.due_time,t.due_day_offset)}:null;});
    day=new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
   }
   let after:string|null=null;
   do{
    const tasks=await owReminderCandidates(db,ctx,after);if(!tasks.length)break;
    for(const t of tasks){
     const phase=t.status==='submitted'?'review':'report';
     for(let level=1;level<=4;level++){
      const minutes=Number(t.snapshot.reminder_minutes[level-1]);
      const claims=await owClaimReminder(db,ctx,t.id,t.round,phase,level,minutes);
      for(const claim of claims){
       const reminderId=String(claim.id);
       if(!await owReminderStillNeeded(db,ctx,t.id,t.round,phase)){await owFinishReminder(db,ctx,reminderId,'cancelled','Công việc đã đáp ứng hoặc được miễn');continue;}
       if(!claim.channel_id||!claim.uid){await owFinishReminder(db,ctx,reminderId,'failed','Chưa cấu hình kênh hoặc UID Zalo người nhận');continue;}
       try{const result=await send(dataDir,{workspaceId,channelId:String(claim.channel_id),threadId:String(claim.uid),peerKind:'direct',text:String(claim.message),source:'web'});
        if(!result.msgIds.length)await owFinishReminder(db,ctx,reminderId,'unknown','Zalo không trả mã tin; cần kiểm tra thủ công');
        else await owFinishReminder(db,ctx,reminderId,'sent',null,result.msgIds);
       }catch(e){const error=e as Error&{code?:string};await owFinishReminder(db,ctx,reminderId,isPlatformRejected(e)||error.code==='NOT_CONNECTED'?'failed':'unknown',error.message.slice(0,500));}
      }
      // One escalation stage per minute; multiple supervisors at the same stage are intentional.
      if(claims.length)break;
     }
    }
    after=tasks.length===100?tasks.at(-1)!.id:null;
   }while(after);
  }catch(e){logger.error(`orchids_work.worker workspace=${workspaceId}: ${(e as Error).message}`);}
 }
}
export function startOwWorker(db:Db,dataDir:string){let running:Promise<void>|null=null,stopped=false;
 const run=()=>{if(!running&&!stopped)running=owTick(db,dataDir).catch(e=>logger.error(`orchids_work.worker: ${(e as Error).message}`)).finally(()=>{running=null;});};
 const timer=setInterval(run,60000);timer.unref();run();return async()=>{stopped=true;clearInterval(timer);await running;};
}
