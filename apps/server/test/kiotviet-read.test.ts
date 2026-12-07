import { describe,it,expect,vi,afterEach } from 'vitest';
import { KvQuery,applyKvPolicy,kvNormalize,kvPagePath,kvParsePage,kvCsv,kvCsvCell,kvGet,kvExportColumns,kvFlatten,kvHash } from '../src/kiotviet-read.js';
import { encryptSecret } from '@penai/shared';
import { mcpResourceRequest, mcpTokenResourceMatches } from '../src/mcp-server.js';
const admin={branches:null,financial:true};const restricted={branches:[1],financial:false};
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
describe('KiotViet read authorization and real API filter conventions',()=>{
  it('never adds read scope to old/default Zalo connections; binds KiotViet to its own resource',()=>{
    const o='https://test.example';
    expect(mcpResourceRequest(o,undefined,undefined)?.scopes).not.toContain('kiotviet:read');
    expect(mcpResourceRequest(o,o+'/mcp/kiotviet',undefined)).toEqual({path:'/mcp/kiotviet',scopes:['kiotviet:read']});
    expect(mcpResourceRequest(o,undefined,'kiotviet:read offline_access')?.path).toBe('/mcp/kiotviet');
    expect(mcpResourceRequest(o,o+'/mcp','kiotviet:read')).toBeNull();
    expect(mcpResourceRequest(o,o+'/mcp/kiotviet','zalo:send')).toBeNull();
    expect(mcpResourceRequest(o,'https://evil.example/mcp','kiotviet:read')).toBeNull();
    expect(mcpTokenResourceMatches(o,'/mcp',o)).toBe(true);
    expect(mcpTokenResourceMatches(o,'/mcp/kiotviet',o)).toBe(false);
    expect(mcpTokenResourceMatches(o,'/mcp/kiotviet',o+'/mcp')).toBe(false);
  });
  it('requires valid inclusive dates and rejects misleading filters and arbitrary paths',()=>{
    for(const q of [{kind:'inventory',from:'2026-01-01'},{kind:'invoices',supplier_ids:[1]},{kind:'purchase_orders',from:'2026-02-30'},{kind:'invoices',from:'2026-12-06',to:'2026-12-01'},{kind:'../orders'},{kind:'products',url:'https://evil.test'}])expect(KvQuery.safeParse(q).success).toBe(false);
  });
  it('forces branch intersection and uses supplierIds, not silently ignored supplierId',()=>{
    expect(applyKvPolicy({kind:'purchase_orders'},restricted).branch_ids).toEqual([1]);
    expect(()=>applyKvPolicy({kind:'products',branch_ids:[2]},restricted)).toThrow('BRANCH_NOT_ALLOWED');
    const p=new URL(kvPagePath({kind:'purchase_orders',supplier_ids:[7],branch_ids:[1],from:'2026-11-01',to:'2026-11-30'},100),'https://x');
    expect(p.searchParams.get('supplierIds')).toBe('7');expect(p.searchParams.has('supplierId')).toBe(false);expect(p.searchParams.get('currentItem')).toBe('100');
    expect(p.searchParams.get('toPurchaseDate')).toBe('2026-11-30T23:59:59.999');
    const multi=new URL(kvPagePath({kind:'purchase_orders',branch_ids:[1,2],supplier_ids:[7,8]},0),'https://x');
    expect(multi.searchParams.has('branchIds')).toBe(false);expect(multi.searchParams.has('supplierIds')).toBe(false);
  });
  it('filters ignored upstream branch/supplier/time filters and converts timestamp days to Vietnam time',()=>{
    const q=applyKvPolicy({kind:'purchase_orders',supplier_ids:[7],from:'2026-11-02',to:'2026-11-02'},restricted);
    const r={id:1,branchId:1,supplierId:7,purchaseDate:'2026-11-01T18:00:00Z',purchaseOrderDetails:[{quantity:2,price:100}],total:200};
    expect(kvNormalize(r,q,restricted)).toMatchObject({id:1,lines:[{quantity:2}]});
    expect(JSON.stringify(kvNormalize(r,q,restricted))).not.toContain('price');
    expect(kvNormalize({...r,branchId:2},q,restricted)).toBeNull();
    expect(kvNormalize({...r,supplierId:8},q,restricted)).toBeNull();
    expect(kvNormalize({...r,purchaseDate:'2026-11-03T00:00:00'},q,restricted)).toBeNull();
    expect(()=>kvNormalize({...r,purchaseDate:null},q,restricted)).toThrow('TRANSACTION_DATE_MISSING');
  });
  it('removes forbidden inventory branches and financial fields recursively',()=>{
    const row={id:1,basePrice:99,phone:'secret',inventories:[{branchId:1,onHand:3,cost:5},{branchId:2,onHand:4,cost:6}]};
    expect(kvNormalize(row,applyKvPolicy({kind:'inventory'},restricted),restricted)).toEqual({id:1,inventories:[{branchId:1,onHand:3}]});
    expect(()=>kvNormalize({id:1},{kind:'inventory'},admin)).toThrow('INVENTORY_MISSING');
  });
  it('normalizes transfers at either authorized endpoint; rejects transfers between other branches',()=>{
    const r={id:1,fromBranchId:1,toBranchId:2,details:[{productCode:'SP1',transferredQuantity:3}]};
    expect(kvNormalize(r,{kind:'transfers'},admin)?.lines).toHaveLength(1);
    expect(kvNormalize(r,{kind:'transfers',branch_ids:[1]},restricted)?.lines).toHaveLength(1);
    expect(kvNormalize({...r,fromBranchId:3,toBranchId:4},{kind:'transfers',branch_ids:[1]},restricted)).toBeNull();
  });
  it('rejects incomplete or malformed pages instead of treating them as zero records',()=>{
    for(const p of [{data:[]},{total:3},{total:2,data:[{id:'1'}]},{total:-1,data:[]}])expect(()=>kvParsePage(p)).toThrow('KIOT_SCHEMA');
    expect(kvParsePage({total:0,data:[]})).toEqual({total:0,rows:[]});
  });
  it('ignores API line/inventory ordering without ignoring changed quantities or duplicate lines',()=>{
    const lineA={productId:1,quantity:2,price:100},lineB={productId:2,quantity:3,price:200};
    const raw={id:1,branchId:1,invoiceDetails:[lineA,lineB,lineA]};
    const a=kvNormalize(raw,{kind:'invoices'},admin),b=kvNormalize({...raw,invoiceDetails:[lineB,lineA,lineA]},{kind:'invoices'},admin);
    expect(kvHash(a)).toBe(kvHash(b));expect(a?.lines).toHaveLength(3);
    expect(kvHash(a)).not.toBe(kvHash(kvNormalize({...raw,invoiceDetails:[{...lineA,quantity:4},lineB,lineA]},{kind:'invoices'},admin)));
    const inventory={id:1,inventories:[{branchId:1,onHand:2},{branchId:2,onHand:3}]};
    expect(kvHash(kvNormalize(inventory,{kind:'inventory'},admin))).toBe(kvHash(kvNormalize({...inventory,inventories:[...inventory.inventories].reverse()},{kind:'inventory'},admin)));
    expect(kvHash({a:1,b:{x:2,y:3}})).toBe(kvHash({b:{y:3,x:2},a:1}));
  });
  it('flattens line quantities without losing document IDs and escapes CSV formula injection',()=>{
    const row={id:1,code:'PN1',description:'  =IMPORTXML("evil")',lines:[{productId:2,quantity:3},{productId:4,quantity:5}]};
    expect(kvFlatten(row)).toHaveLength(2);const csv=kvCsv([row]);expect(csv).toContain("'  =IMPORTXML");expect(csv).toContain('line_quantity');
    expect(kvExportColumns('invoices',false)).not.toContain('line_price');
    expect(kvExportColumns('invoices',true)).toContain('line_price');
    expect(kvCsvCell(-3)).toBe('"-3"');expect(kvCsvCell('-3+2')).toBe('"\'-3+2"');
  });
  it('uses saved encrypted credentials only on OAuth and fixed GET destinations; sanitizes API failures',async()=>{
    vi.stubEnv('PENAI_MASTER_KEY',Buffer.alloc(32,1).toString('base64'));
    const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({access_token:'private-token'}),{status:200}))
      .mockResolvedValueOnce(new Response(JSON.stringify({total:1,data:[{id:1}]}),{status:200}));vi.stubGlobal('fetch',fetch);
    const c={retailer:'read-test',clientIdEncrypted:encryptSecret('private-id'),clientSecretEncrypted:encryptSecret('private-secret'),updatedAt:new Date()};
    expect(await kvGet(c,'/products?pageSize=100')).toMatchObject({total:1});
    expect(fetch.mock.calls[0]![1].method).toBe('POST');expect(fetch.mock.calls[1]![1].method).toBe('GET');
    expect(String(fetch.mock.calls[1]![0])).toBe('https://public.kiotapi.com/products?pageSize=100');
    await expect(kvGet(c,'/orders/1')).rejects.toThrow('PATH_NOT_ALLOWED');expect(fetch).toHaveBeenCalledTimes(2);
  });
});
