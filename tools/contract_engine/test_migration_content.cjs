const {test}=require('node:test'),assert=require('node:assert/strict');
const {assertB03}=require('./migration_b03_fixture.cjs');
const {planMigration}=require('./dist/migration.cjs');
const {evaluateSchemas}=require('./dist/schema_evaluation.cjs');

for(const targetVersion of ['2.0','3.0.4'])for(const format of ['yaml','json'])
test(`${format} ${targetVersion} contentSchema without a media annotation stays inactive and independently addressable`,async()=>{
 await assertB03({format,targetVersion,schema:{type:'string',contentSchema:{type:'object',required:['n'],
  properties:{n:{type:'integer',enum:['EXACT'],description:'Decoded independent value'},next:{$ref:'#/components/schemas/Value/contentSchema'}}}},
  independent:'contentSchema',samples:['"arbitrary undecoded content"','"not JSON"','null','{}','{"n":9007199254740993.00}',
   '{"n":9007199254740992}','{"n":9007199254740993,"next":{"n":9007199254740993}}']});
});
for(const targetVersion of ['2.0','3.0.4'])for(const format of ['yaml','json'])
test(`${format} ${targetVersion} nonstring content annotations preserve values without activating decoding`,async()=>{
 await assertB03({format,targetVersion,schema:{type:'object',contentEncoding:'base16',contentMediaType:'application/json',
  contentSchema:{patternProperties:{'^unsupported':{type:'integer'}}},properties:{n:{type:'integer',enum:['EXACT']}}},
  samples:['null','"00ff"','[]','{}','{"n":9007199254740993.00}','{"n":9007199254740992}']});
});
test('active decoded-content meaning retains a target-vocabulary refusal; it is never made an assertion',async()=>{
 const root='file:///content-policy/api.json',text=JSON.stringify({openapi:'3.2.1',info:{title:'Content annotation',version:'1'},paths:{},components:{schemas:{
  Value:{type:'string',contentMediaType:'application/json',contentSchema:{type:'object',required:['n']}},
 }}}),input={root,snapshot:'content-policy',resources:[{id:root,text,generation:0}],targetVersion:'3.0.4',destination:'file:///content-output/'};
 const checked=await evaluateSchemas({...input,runtimeInstances:['"not JSON"','"{}"'].map(text=>({subject:'response-body',location:'content',text,
  schema:{resource:root,pointer:'/components/schemas/Value'}}))});
 assert.equal(checked.complete,true,JSON.stringify(checked.findings));assert.deepEqual(checked.runtimeEvaluations.map(value=>value.valid),[true,true]);
 const review=await planMigration(input);assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);
 assert(review.problems.some(value=>value.code==='migration.schema.contentSchema'&&value.reason==='target-representation'));
 assert.equal(input.resources[0].text,text);
});
for(const targetVersion of ['3.1.0','3.1.1','3.1.2','3.2.0'])test(`modern target ${targetVersion} retains all active content annotations`,async()=>{
 await assertB03({targetVersion,schema:{type:'string',contentEncoding:'base16',contentMediaType:'application/json',
  contentSchema:{type:'object',properties:{n:{type:'integer',enum:['EXACT']}}}},independent:'contentSchema',
  samples:['"arbitrary"','""','{}','{"n":9007199254740993.00}','null']});
});

for(const format of ['yaml','json'])for(const independent of [false,true])
test(`${format} inactive content self-reference ${independent?'retains its independent target':'does not require a live target'}`,async()=>{
 await assertB03({format,schema:{type:'string',contentSchema:{type:'object',properties:{next:{$ref:'#/components/schemas/Value/contentSchema'}}}},
  independent:independent?'contentSchema':undefined,samples:['"undecoded"','{}','{"next":{}}','null'],expected:[true,false,false,false]});
});

for(const format of ['yaml','json'])for(const independent of [false,true])
test(`${format} raw inactive unsupported content ${independent?'keeps the independent refusal':'does not block captured bytes'}`,async()=>{
 const YAML=require('yaml'),{analyse}=require('./dist/model.cjs'),{requestOperation}=require('./dist/execution.cjs');
 const root='file:///raw-content/api.'+format,type='application/octet-stream';
 const raw=()=>({schema:{contentMediaType:type,contentSchema:{patternProperties:{'^unsupported':{type:'integer'}}}}});
 const document={openapi:'3.2.1',info:{title:'Raw inactive content',version:'1'},servers:[{url:'https://api.invalid'}],paths:{'/raw':{post:{
  requestBody:{content:{[type]:raw()}},responses:{200:{description:'Reply',content:{[type]:raw()}}}
 }}},'x-exact':'EXACT',...(independent?{components:{schemas:{Independent:{$ref:'#/paths/~1raw/post/requestBody/content/application~1octet-stream/schema/contentSchema'}}}}:{})};
 const text=(format==='yaml'?'# Keep raw source\r\n'+YAML.stringify(document).replaceAll('\n','\r\n'):JSON.stringify(document))
  .replaceAll('"EXACT"','9007199254740993.00').replaceAll('EXACT','9007199254740993.00');
 const input={root,snapshot:'raw-inactive-content',resources:[{id:root,text,generation:2}],targetVersion:'3.0.4',destination:'file:///raw-content-output/'};
 assert.equal(analyse(input).status,'complete');
 const wire=async(packet,bytes)=>{
  const plan=requestOperation({...packet,resource:packet.root,pointer:'/paths/~1raw/post'});
  const media=[plan.requestBody.content.find(value=>value.mediaType===type),plan.responses.find(value=>value.status==='200').content.find(value=>value.mediaType===type)];
  const result=await evaluateSchemas({...packet,runtimeInstances:media.map((value,index)=>({subject:index?'response-body':'request-body',location:type,
   text:bytes.toString('base64'),mediaBase64:true,mediaType:type,media:value.definition??value.source}))});
  assert.equal(result.complete,true,JSON.stringify(result.runtimeFindings));assert.equal(result.runtimeEvaluations.length,2);
  return result.runtimeEvaluations.map(value=>({complete:value.complete,valid:value.valid}));
 };
 const corpus=[Buffer.alloc(0),Buffer.from([0,255,128])],before=[];
 for(const bytes of corpus){const value=await wire(input,bytes);assert(value.every(result=>result.complete&&result.valid));before.push(value);}
 const review=await planMigration(input);
 if(independent){
  assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);assert.deepEqual(review.changes,[]);
  assert(review.problems.some(value=>value.code==='migration.schema.patternProperties'&&value.reason==='implementation'),JSON.stringify(review.problems));
 }else{
  assert.equal(review.complete,true,JSON.stringify(review.problems));
  const output={root:review.outputRoot,snapshot:'raw-content-cold',resources:review.outputs.map(value=>({...value,generation:0}))};
  assert.equal(analyse(output).status,'complete');
  for(const [index,bytes]of corpus.entries())assert.deepEqual(await wire(output,bytes),before[index]);
  assert(review.outputs.some(value=>value.text.includes('9007199254740993.00')));
 }
 assert.equal(input.resources[0].text,text);
});
