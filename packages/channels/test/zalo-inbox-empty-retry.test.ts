import {it,expect,vi} from 'vitest';
import {ZaloPersonalChannel} from '../src/zalo-personal.js';
import type {Message} from 'zca-js';
it('archives a nonempty retry and never saves zero-byte media',async()=>{
 const save=vi.fn(async(_bytes:Buffer,_ext:string)=>'/saved/photo.jpg'),log=vi.fn();
 const c=new ZaloPersonalChannel({id:'retry',name:'test',token:'{}',config:{},requirePairing:true,onInbound:async()=>({kind:'ignore'}),onMessageLog:log,saveInboxFile:save});
 const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:200})).mockResolvedValue(new Response(Buffer.from([255,216,255,217]),{status:200,headers:{'content-type':'image/jpeg'}}));
 vi.stubGlobal('fetch',fetcher);
 try{
  await (c as unknown as {logListenerMessage:(m:Message,p:string,t:string,s:string,n:string)=>Promise<void>}).logListenerMessage({isSelf:false,data:{msgId:'empty-retry',msgType:'chat.photo',content:{href:'https://photo-stal-1.zdn.vn/gr/jpg/fixture.jpg'}}} as Message,'direct','customer','customer','test');
  expect(fetcher).toHaveBeenCalledTimes(2);expect(save).toHaveBeenCalledTimes(1);expect(save.mock.calls[0]![0]).toEqual(Buffer.from([255,216,255,217]));
 }finally{vi.unstubAllGlobals();}
});
