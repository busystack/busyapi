const {test}=require('node:test'),assert=require('node:assert/strict'),YAML=require('yaml');
const {createHash}=require('node:crypto');
const {planMigration}=require('./dist/migration.cjs'),{analyse}=require('./dist/model.cjs');
const {evaluateSchemas}=require('./dist/schema_evaluation.cjs');
const {SourceDocument}=require('./dist/document.cjs');
for(const version of ['3.1.0','3.1.1','3.1.2','3.2.0','3.2.1'])for(const format of ['yaml','json'])for(const tail of ['constrained','true','false'])for(const maxItems of [0,1,3])test(`${version} ${format} ${tail} tuple tail maxItems=${maxItems} reaches Swagger with one independent owner`,async()=>{
 const root='file:///approved/api.'+format,schema=tail==='constrained'?{type:'integer',minimum:'EXACT'}:tail==='true';
 const stem='_migrated_tuple_tail_'+createHash('sha256').update(JSON.stringify([root,'/components/schemas/Tuple/items'])).digest('hex').slice(0,24);
 const value={openapi:version,info:{title:'Tail owner 雪',version:'business'},paths:{},components:{schemas:{
  Tuple:{type:'array',prefixItems:[{type:'string'}],items:schema,maxItems},Tail:{$ref:'#/components/schemas/Tuple/items'},[stem]:{type:'boolean'}
 }},'x-literal':{items:schema,n:'EXACT',flag:false}};
 const text=(format==='yaml'?'# Keep tail\r\n'+YAML.stringify(value,{aliasDuplicateObjects:false}).replaceAll('\n','\r\n'):JSON.stringify(value)).replaceAll('"EXACT"','9007199254740993.00').replaceAll('EXACT','9007199254740993.00');
 const input={root,snapshot:'tail-owner',resources:[{id:root,text,generation:3}],targetVersion:'2.0',destination:'file:///reviewed/'};
 assert.equal(analyse(input).status,'complete');
 const values=['[]','["雪"]','["雪",9007199254740993]','["雪",9007199254740992]','["雪",9007199254740993,9007199254740994]','["雪",9007199254740993,9007199254740994,9007199254740995]','[false]'];
 const evaluate=(capture,container)=>evaluateSchemas({...capture,runtimeInstances:[...values.map(text=>({subject:'response-body',location:'tuple',text,schema:{resource:capture.root,pointer:container+'/Tuple'}})),...['0','9007199254740993','"雪"','null'].map(text=>({subject:'response-body',location:'tail',text,schema:{resource:capture.root,pointer:container+'/Tail'}}))]});
 const before=await evaluate(input,'/components/schemas');assert.equal(before.complete,true,JSON.stringify(before.findings));
 const result=await planMigration(input);assert.equal(result.complete,true,JSON.stringify(result.problems));
 const target={root:result.outputRoot,snapshot:'cold',resources:result.outputs.map(o=>({id:o.id,text:o.text,generation:0}))};assert.equal(analyse(target).status,'complete');
 const after=await evaluate(target,'/definitions');assert.equal(after.complete,true,JSON.stringify(after.findings));assert.deepEqual(after.runtimeEvaluations.map(v=>v.valid),before.runtimeEvaluations.map(v=>v.valid));
 const doc=new SourceDocument(result.outputs.find(o=>o.id===target.root).text,target.root);
 assert.equal(doc.dataJson('/x-literal'),new SourceDocument(text,root).dataJson('/x-literal'));
 assert.equal(doc.dataNode('/definitions/'+stem+'/type').value,'boolean');
 const graph=require('./dist/model.cjs').createGraph(target).graph;
 let independentOwner=graph.scopeAs(target.root,'/definitions/Tail','schema');assert(independentOwner,'The independent named member remains a native Schema');assert(graph.isEntryUse(independentOwner));
 const visited=new Set();
 while(true){
  const identity=JSON.stringify([independentOwner.resource,independentOwner.pointer]);
  assert(!visited.has(identity),'The independent Schema must not become a reference-only cycle');visited.add(identity);
  const reference=graph.referenceAs(independentOwner.resource,independentOwner.pointer,'$ref','schema');
  if(!reference){
   const value=graph.docs.get(independentOwner.resource).dataNode(independentOwner.pointer).value;
   const metadata=['title','description','default','example','examples','externalDocs','xml','readOnly','writeOnly','deprecated'];
   if(!Array.isArray(value?.allOf)||value.allOf.length!==1||!Object.keys(value).every(name=>name==='allOf'||metadata.includes(name)||name.startsWith('x-')))break;
   independentOwner=graph.scopeAs(independentOwner.resource,independentOwner.pointer+'/allOf/0','schema');
   assert(independentOwner,'A single allOf forwarder must contain an actual native Schema');assert(graph.isEntryUse(independentOwner));continue;
  }
  assert.equal(reference.resolution,'resolved');
  assert.notDeepEqual([reference.targetResource,reference.targetPointer],[target.root,'/definitions/'+stem]);
  independentOwner=graph.scopeAs(reference.targetResource,reference.targetPointer,'schema');assert(independentOwner);assert(graph.isEntryUse(independentOwner));
 }
 assert.equal(graph.docs.get(independentOwner.resource).dataNode(independentOwner.pointer).kind,'object');
 assert.equal(input.resources[0].text,text);
});
test('a proved unbounded order-sensitive type tail reports the actual Swagger vocabulary limitation',async()=>{
 const root='file:///approved/api.json',text=JSON.stringify({openapi:'3.1.2',info:{title:'Unbounded tail',version:'1'},paths:{},components:{schemas:{Tuple:{prefixItems:[{type:'string'}],items:{type:'integer'}}}}});
 const result=await planMigration({root,snapshot:'unbounded-tail',resources:[{id:root,text,generation:0}],targetVersion:'2.0',destination:'file:///reviewed/'});
 assert.equal(result.complete,false);assert.deepEqual(result.outputs,[]);assert(result.problems.some(p=>p.code==='migration.schema.tuple-tail'&&p.reason==='target-representation'));
});

for(const format of ['yaml','json'])test(`${format} constrained tails use finite same-instance composition and reference proofs`,async()=>{
 const root='file:///approved/bounded.'+format,external='file:///approved/limit.'+format;
 const tuple={prefixItems:[{type:'string'}],items:{type:'integer',minimum:'EXACT'}};
 const models={
  All:{...tuple,allOf:[{$ref:'limit.'+format+'#/$defs/Limit'}]},
  Alternatives:{...tuple,anyOf:[{maxItems:2},{maxItems:4}]},
  Fixed:{...tuple,const:['fixed','EXACT']},
  Enumerated:{...tuple,enum:[['fixed'],['fixed','EXACT'],null]},
  NonArray:{...tuple,type:'string'},
  Unreachable:{prefixItems:[false],items:{type:'integer'}},
  Counted:{...tuple,contains:true,maxContains:3},
  ImpossibleCount:{...tuple,contains:false},
  Choice:{$ref:'#/components/schemas/Alternatives/anyOf/0'},
 };
 const value={openapi:'3.2.1',info:{title:'Finite graph bounds',version:'1'},paths:{},components:{schemas:models}};
 const render=value=>(format==='yaml'?'# Captured bounds 雪\r\n'+YAML.stringify(value).replaceAll('\n','\r\n'):JSON.stringify(value))
  .replaceAll('"EXACT"','9007199254740993.00').replaceAll('EXACT','9007199254740993.00');
 const input={root,snapshot:'finite-bounds',resources:[{id:root,text:render(value),generation:1},
  {id:external,text:render({$defs:{Limit:{allOf:[{maxItems:3}],properties:{nested:{$ref:'#/$defs/Limit'}}}}}),generation:2}],targetVersion:'2.0',destination:'file:///converted/'};
 const instances=['null','"x"','[]','["fixed"]','["fixed",9007199254740993]','["fixed",0]',
  '["fixed",9007199254740993,9007199254740994]','["fixed",9007199254740993,9007199254740994,9007199254740995]'];
 const evaluate=(packet,prefix)=>evaluateSchemas({...packet,runtimeInstances:Object.keys(models).flatMap(name=>instances.map(text=>({
  subject:'response-body',location:name+text,text,schema:{resource:packet.root,pointer:prefix+'/'+name}})))});
 const before=await evaluate(input,'/components/schemas');assert.equal(before.complete,true,JSON.stringify(before.findings));
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const cold={root:review.outputRoot,resources:review.outputs.map(output=>({id:output.id,text:output.text,generation:0})),snapshot:'cold-bounds'};
 const after=await evaluate(cold,'/definitions');assert.equal(after.complete,true,JSON.stringify(after.findings));
 assert.deepEqual(after.runtimeEvaluations.map(result=>result.valid),before.runtimeEvaluations.map(result=>result.valid));
});

for(const format of ['yaml','json'])for(const prefix of ['type','enum','reference','conjunction'])
test(`${format} unbounded ${prefix} prefixes retain positional assertions while a uniform owner constrains the tail`,async()=>{
 const root='file:///uniform-tuple/api.'+format;
 const item=prefix==='type'?{type:'integer',minimum:'EXACT'}:prefix==='enum'?{enum:['EXACT',0]}:
  prefix==='reference'?{$ref:'#/components/schemas/Prefix'}:{allOf:[{type:'integer'},{minimum:'EXACT'}]};
 const document={openapi:'3.2.1',info:{title:'Uniform tuple tail',version:'1'},paths:{},components:{schemas:{
  Tuple:{type:'array',prefixItems:[item],items:{$ref:'#/components/schemas/TailType'}},
  Prefix:{type:'integer',minimum:'EXACT'},TailType:{type:'number'},
  IndependentPrefix:{$ref:'#/components/schemas/Tuple/prefixItems/0'},
  IndependentTail:{$ref:'#/components/schemas/Tuple/items'},
 }},'x-history':{prefixItems:[item],items:{$ref:'#/components/schemas/TailType'},exact:'EXACT'}};
 const text=(format==='yaml'?'# Keep unbounded source\r\n'+YAML.stringify(document,{aliasDuplicateObjects:false}):JSON.stringify(document))
  .replaceAll('"EXACT"','9007199254740993.00').replaceAll('EXACT','9007199254740993.00');
 const input={root,snapshot:'uniform-'+prefix,resources:[{id:root,text,generation:4}],targetVersion:'2.0',destination:'file:///uniform-output/'};
 assert.equal(analyse(input).status,'complete');
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 assert.equal(review.identity,(await planMigration(input)).identity);
 const output={root:review.outputRoot,snapshot:'cold-uniform',resources:review.outputs.map(resource=>({id:resource.id,text:resource.text,generation:0}))};
 assert.equal(analyse(output).status,'complete');
 const values=['null','0','9007199254740993','[]','[0]','[9007199254740993]','[9007199254740993,0.25,-1e999]',
  '[9007199254740992,1]','[9007199254740993,"bad"]','["bad",1]'];
 for(const name of ['Tuple','IndependentPrefix','IndependentTail']){
  const evaluate=async(packet,pointer)=>{
   const result=await evaluateSchemas({...packet,runtimeInstances:values.map(text=>({subject:'response-body',location:'application/json',text,schema:{resource:packet.root,pointer}}))});
   assert.equal(result.complete,true,JSON.stringify(result.findings));return result.runtimeEvaluations.map(value=>value.valid);
  };
  assert.deepEqual(await evaluate(output,'/definitions/'+name),await evaluate(input,'/components/schemas/'+name),name);
 }
 const owner=new SourceDocument(review.outputs.find(resource=>resource.id===output.root).text,output.root);
 assert.equal(owner.dataNode('/definitions/Tuple/maxItems'),undefined);
 assert.equal(owner.dataJson('/x-history'),new SourceDocument(text,root).dataJson('/x-history'));
 assert.equal(input.resources[0].text,text);
});

for(const tail of [{type:'integer',description:'Tail-only annotation'},{type:'integer'}])
test('uniform tuple proofs preserve annotations and exact nonintegral prefix values',async()=>{
 const root='file:///uniform-negative/api.json',schema={prefixItems:[{enum:['FRACTION']}],items:tail};
 const text=JSON.stringify({openapi:'3.2.1',info:{title:'No invented implication',version:'1'},paths:{},components:{schemas:{Tuple:schema}}})
  .replace('"FRACTION"','1e-99999');
 const review=await planMigration({root,snapshot:'uniform-negative',resources:[{id:root,text,generation:0}],targetVersion:'2.0',destination:'file:///uniform-negative-output/'});
 assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);
 assert(review.problems.some(problem=>problem.code==='migration.schema.tuple-tail'&&problem.reason==='implementation'));
});

const {evaluateMigrationAnnotations}=require('./dist/migration_annotations.cjs');
for(const format of ['yaml','json'])test(`${format} a factored property map preserves its prefix additionalProperties domain`,async()=>{
 const root='file:///tuple-domain/api.'+format;
 const node={type:'object',properties:{id:{type:'integer',description:'Identifier'}},description:'Node item'};
 const document={openapi:'3.2.1',info:{title:'Tuple domain',version:'1'},paths:{},components:{schemas:{
  Tuple:{type:'array',prefixItems:[{...node,additionalProperties:false}],items:{$ref:'#/components/schemas/Node'}},Node:node,
 }}};
 const text=format==='yaml'?YAML.stringify(document):JSON.stringify(document);
 const input={root,snapshot:'tuple-domain',targetVersion:'2.0',destination:'file:///tuple-domain-output/',resources:[{id:root,text,generation:1}]};
 const values=['[]','[{"id":1}]','[{"id":"bad"}]','[{"id":1,"other":true}]','[{"id":1},{"id":2}]'];
 const evaluate=async(packet,prefix)=>{
  const result=await evaluateMigrationAnnotations({...packet,runtimeInstances:values.map(text=>({subject:'response-body',text,
   location:'Tuple',schema:{resource:packet.root,pointer:prefix+'/Tuple'}}))});
  assert.equal(result.checked.complete,true,JSON.stringify(result.checked.findings));
  return {valid:result.checked.runtimeEvaluations.map(value=>value.valid),annotations:result.annotations};
 };
 const before=await evaluate(input,'/components/schemas');assert.deepEqual(before.valid,[true,true,false,false,true]);
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const moved='file:///tuple-domain-moved/';
 const output={root:new URL(review.outputs.find(output=>output.id===review.outputRoot).path,moved).href,snapshot:'cold-tuple-domain',
  resources:review.outputs.map(output=>({id:new URL(output.path,moved).href,text:output.text,generation:0}))};
 assert.equal(analyse(output).status,'complete');assert.deepEqual(await evaluate(output,'/definitions'),before);
 assert.equal(input.resources[0].text,text);
});
for(const version of ['3.1.0','3.1.1','3.1.2','3.2.0','3.2.1'])for(const format of ['yaml','json'])
for(const mode of ['bounds','integer-lattice','finite-prefix','object','factored-metadata','keyword-factor'])
test(`${version} ${format} unbounded ${mode} tail proof preserves exact assertions, annotations and independent owners`,async()=>{
 const root='file:///tail-proof/api.'+format;
 const node={type:'object',required:['id'],properties:{id:{type:'integer',enum:['EXACT'],...(mode==='factored-metadata'?{readOnly:true}:{})}},description:'Node item'};
 const prefix=mode==='integer-lattice'?{type:'number',multipleOf:1,description:'Prefix integer lattice'}:
  mode==='bounds'?{type:'integer',minimum:8,maximum:20,multipleOf:4,description:'Prefix only'}:
  mode==='finite-prefix'?{enum:['EXACT']}:
  mode==='object'?{type:'object',required:['id'],properties:{id:{type:'integer',enum:['EXACT']}},additionalProperties:false,description:'Prefix object'}:
  mode==='keyword-factor'?{...node,maxProperties:2}:
  {allOf:[{$ref:'#/components/schemas/Node'},{required:['tag'],properties:{tag:{type:'string',enum:['prefix'],readOnly:true}}}]};
 const tail=mode==='integer-lattice'?{type:'integer'}:
  mode==='bounds'?{type:'number',minimum:0,maximum:20,multipleOf:2}:
  mode==='finite-prefix'?{type:'integer',minimum:'EXACT'}:
  mode==='object'?{type:'object',required:['id'],properties:{id:{type:'number',minimum:0}}}:{$ref:'#/components/schemas/Node'};
 const schema={$ref:'#/components/schemas/Tuple'};
 const document={openapi:version,info:{title:'Tail proofs',version:'1'},servers:[{url:'https://api.invalid'}],paths:{'/value':{post:{
  requestBody:{content:{'application/json':{schema}}},responses:{200:{description:'Value',content:{'application/json':{schema}}}},
 }}},components:{schemas:{Tuple:{type:'array',prefixItems:[prefix],items:tail},Node:node,
  IndependentPrefix:{$ref:'#/components/schemas/Tuple/prefixItems/0'},IndependentTail:{$ref:'#/components/schemas/Tuple/items'}}},
  'x-history':{prefixItems:[prefix],items:tail,number:'EXACT'}};
 const text=(format==='yaml'?'# Preserve tuple aliases\r\n'+YAML.stringify(document).replaceAll('\n','\r\n'):JSON.stringify(document)).replace(/"?EXACT"?/g,'9007199254740993.00');
 const input={root,snapshot:'tail-proof-'+mode,resources:[{id:root,text,generation:6}],targetVersion:'2.0',destination:'file:///tail-proof-output/'};
 const samples=['null','0','[]','[8]','[8,0,2,20]','[4,2]','[8,1]','[8,22]','[0.5,0]','[0,0.5]',
  '[9007199254740993,9007199254740994]','[9007199254740992,9007199254740993]',
  '[{"id":9007199254740993}]','[{"id":9007199254740993},{"id":0}]',
  '[{"id":9007199254740993,"tag":"prefix"},{"id":9007199254740993}]',
  '[{"id":9007199254740993,"tag":"bad"},{"id":9007199254740993}]',
  '[{"id":9007199254740993,"tag":"prefix"},{}]',
  '[{"id":9007199254740993,"a":false,"b":false}]'];
 const evaluate=async(packet,legacy)=>{
  const runtimeInstances=['request-body','response-body'].flatMap(subject=>samples.map(text=>({subject,text,location:subject,
   schema:{resource:packet.root,pointer:subject==='request-body'?(legacy?'/paths/~1value/post/parameters/0/schema':'/paths/~1value/post/requestBody/content/application~1json/schema'):
    legacy?'/paths/~1value/post/responses/200/schema':'/paths/~1value/post/responses/200/content/application~1json/schema'}})));
  const result=await evaluateMigrationAnnotations({...packet,runtimeInstances});
  assert.equal(result.checked.complete,true,JSON.stringify(result.checked.findings));assert(result.checked.runtimeEvaluations.every(value=>value.complete));
  assert.equal(result.annotations.length,runtimeInstances.length);
  return {valid:result.checked.runtimeEvaluations.map(value=>value.valid),annotations:result.annotations};
 };
 const before=await evaluate(input,false),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output={root:review.outputRoot,snapshot:'cold-tail-proof',resources:review.outputs.map(output=>({...output,generation:0}))};
 assert.deepEqual(await evaluate(output,true),before);
 for(const name of ['IndependentPrefix','IndependentTail']){
  const check=async(packet,prefix)=>{
   const result=await evaluateSchemas({...packet,runtimeInstances:samples.map(text=>({subject:'response-body',text,location:name,
    schema:{resource:packet.root,pointer:prefix+'/'+name}}))});
   assert.equal(result.complete,true,JSON.stringify(result.findings));return result.runtimeEvaluations.map(value=>value.valid);
  };
  assert.deepEqual(await check(output,'/definitions'),await check(input,'/components/schemas'));
 }
 const doc=new SourceDocument(output.resources.find(resource=>resource.id===output.root).text,output.root);
 assert.equal(doc.dataNode('/definitions/Tuple/maxItems'),undefined,'An unbounded language must not acquire a semantic cutoff');
 assert.equal(doc.dataJson('/x-history'),new SourceDocument(text,root).dataJson('/x-history'));assert.equal(input.resources[0].text,text);
});

const restrictedTupleRoutes=[...['2.0','3.1.0','3.1.1','3.1.2','3.2.0','3.2.1'].map(version=>[version,'3.0.4']),
 ...['3.0.0','3.0.1','3.0.2','3.0.3'].flatMap(target=>[['3.2.1',target],['2.0',target]])];
for(const [version,targetVersion]of restrictedTupleRoutes)for(const format of ['yaml','json'])for(const mode of ['homogeneous','finite','single','unreachable'])
test(`${version} ${format} ${targetVersion} ${mode} positional schemas retain actual item annotations and reachable lengths`,async()=>{
 const root='file:///restricted-tuples/api.'+format,legacy=version==='2.0',keyword=legacy?'items':'prefixItems',holder=legacy?'definitions':'components/schemas';
 const item={type:'string',description:'Every item'};
 const tuple=mode==='homogeneous'?{type:'array',[keyword]:[{},{}],...(legacy?{}:{items:true})}:
  mode==='finite'?{type:'array',[keyword]:[{enum:['prefix']},{enum:['EXACT',false]}],...(legacy?{}:{items:{enum:[null]}}),maxItems:legacy?2:3}:
  mode==='single'?{type:'array',[keyword]:[item,{type:'integer'}],...(legacy?{}:{items:false}),maxItems:1}:
  {[keyword]:[...(legacy?[{allOf:[{type:'string'},{type:'integer'}]}]:[false]),item],...(legacy?{maxItems:0}:{items:{type:'integer'}})};
 if(mode==='homogeneous'&&!legacy){tuple.prefixItems=[item,item];tuple.items=item;}
 const schemas={Tuple:tuple,Prefix:{$ref:'#/'+holder+'/Tuple/'+keyword+'/0'}};
 if(!legacy)schemas.Tail={$ref:'#/'+holder+'/Tuple/items'};
 const document={[legacy?'swagger':'openapi']:version,info:{title:'Restricted tuples',version:'1'},paths:{},
  ...(legacy?{definitions:schemas}:{components:{schemas}}),'x-history':{tuple,number:'EXACT'}};
 const text=(format==='yaml'?'# Keep positional source\r\n'+YAML.stringify(document).replaceAll('\n','\r\n'):JSON.stringify(document)).replace(/"?EXACT"?/g,'9007199254740993.00');
 const input={root,snapshot:'restricted-tuple-'+mode,resources:[{id:root,text,generation:3}],targetVersion,destination:'file:///restricted-tuple-output/'};
 const samples=['null','false','0','[]','["snow 雪"]','["snow 雪","next"]','["prefix",9007199254740993]',
  '["prefix",false,null]','["prefix",9007199254740992]','["prefix",false,null,null]','[0]'];
 const evaluate=async(packet,prefix)=>{
  const result=await evaluateMigrationAnnotations({...packet,runtimeInstances:Object.keys(schemas).flatMap(name=>samples.map(text=>({
   subject:'response-body',text,location:name,schema:{resource:packet.root,pointer:prefix+'/'+name}})))});
  assert.equal(result.checked.complete,true,JSON.stringify(result.checked.findings));assert(result.checked.runtimeEvaluations.every(value=>value.complete));
  return {valid:result.checked.runtimeEvaluations.map(value=>value.valid),annotations:result.annotations};
 };
 const before=await evaluate(input,'/'+holder),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output={root:review.outputRoot,snapshot:'restricted-cold',resources:review.outputs.map(output=>({...output,generation:0}))};
 assert.deepEqual(await evaluate(output,'/components/schemas'),before);
 const doc=new SourceDocument(output.resources.find(resource=>resource.id===output.root).text,output.root);
 assert.equal(doc.dataNode('/components/schemas/Tuple/items').kind,'object');assert.equal(doc.dataNode('/components/schemas/Tuple/prefixItems'),undefined);
 assert.equal(doc.dataJson('/x-history'),new SourceDocument(text,root).dataJson('/x-history'));assert.equal(input.resources[0].text,text);
 if(mode==='unreachable'){assert.equal(before.valid[3],true);assert.equal(before.valid[4],false);}
});

for(const format of ['yaml','json'])for(const tail of ['items','unevaluatedItems'])
test(`${format} finite integer ${tail} retains exact bounds, source acceptance and independent item owners in 3.0`,async()=>{
 const root='file:///finite-integer-tail/api.'+format;
 const document={openapi:'3.2.1',info:{title:'Finite integer tails',version:'1'},paths:{},components:{schemas:{
  Tuple:{type:'array',prefixItems:[{enum:['EXACT']},{type:'boolean'}],[tail]:{type:'integer',minimum:-0.5,exclusiveMaximum:1.5},maxItems:3},
  Tail:{$ref:'#/components/schemas/Tuple/'+tail},Prefix:{$ref:'#/components/schemas/Tuple/prefixItems/0'},
 }},'x-literal':{number:'EXACT',items:[false,null]}};
 const text=(format==='yaml'?YAML.stringify(document):JSON.stringify(document)).replace(/"?EXACT"?/g,'9007199254740993.00');
 const input={root,snapshot:'finite-integer-'+tail,resources:[{id:root,text,generation:1}],targetVersion:'3.0.4',destination:'file:///finite-integer-output/'};
 const values=['null','[]','[9007199254740993]','[9007199254740992]','[9007199254740993,true,0]',
  '[9007199254740993,false,1]','[9007199254740993,false,-1]','[9007199254740993,true,2]','[9007199254740993,true,0,0]',
  '0','1','1.25','-1','9007199254740993'];
 const evaluate=async packet=>{
  const result=await evaluateMigrationAnnotations({...packet,runtimeInstances:['Tuple','Tail','Prefix'].flatMap(name=>values.map(text=>({
   subject:'response-body',text,location:name,schema:{resource:packet.root,pointer:'/components/schemas/'+name}})))});
  assert.equal(result.checked.complete,true,JSON.stringify(result.checked.findings));
  assert(result.checked.runtimeEvaluations.every(value=>value.complete));
  return {valid:result.checked.runtimeEvaluations.map(value=>value.valid),annotations:result.annotations};
 };
 const before=await evaluate(input),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output={root:review.outputRoot,snapshot:'finite-integer-cold',resources:review.outputs.map(value=>({...value,generation:0}))};
 assert.deepEqual(await evaluate(output),before);assert.deepEqual(before.valid.slice(0,9),[false,true,true,false,true,true,false,false,false]);
 assert.equal(new SourceDocument(output.resources.find(value=>value.id===output.root).text,output.root).dataJson('/x-literal'),new SourceDocument(text,root).dataJson('/x-literal'));
 assert.equal(input.resources[0].text,text);
});

test('a finite language beyond the enumeration budget is a missing proof, not a target impossibility',async()=>{
 const root='file:///finite-budget/api.json',text=JSON.stringify({openapi:'3.2.1',info:{title:'Proof budget',version:'1'},paths:{},components:{schemas:{
  Tuple:{type:'array',maxItems:2,prefixItems:[{enum:['prefix']}],items:{type:'integer',minimum:0,maximum:4096}},
 }}});
 const input={root,snapshot:'finite-budget',resources:[{id:root,text,generation:1}],targetVersion:'3.0.4',destination:'file:///finite-budget-output/'};
 const review=await planMigration(input);assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);
 assert(review.problems.some(value=>value.code==='migration.schema.tuple'&&value.reason==='unavailable-proof'));
 assert(!review.problems.some(value=>value.reason==='target-representation'));assert.equal(input.resources[0].text,text);
});

test('finite tuple source evaluation retains captured external example bytes',async()=>{
 const root='file:///finite-example/api.json',id='file:///finite-example/payload.json',bytes=Buffer.from('[9007199254740993.00,true]');
 const media={schema:{$ref:'#/components/schemas/Tuple'},examples:{Captured:{externalValue:'payload.json'}}};
 const text=JSON.stringify({openapi:'3.2.1',info:{title:'Captured finite proof',version:'1'},paths:{'/echo':{post:{requestBody:{content:{'application/json':media}},
  responses:{200:{description:'Echo',content:{'application/json':media}}}}}},components:{schemas:{Tuple:{type:'array',prefixItems:[{enum:['EXACT']}],items:{type:'boolean'},maxItems:2}}}})
  .replace('"EXACT"','9007199254740993.00');
 const packet=(id,bytes,aliases=[])=>({version:1,id,aliases,generation:1,state:'available',identity:createHash('sha256').update(bytes).digest('hex'),byteLength:bytes.length,base64:bytes.toString('base64')});
 const input={root,snapshot:'captured-finite-proof',resources:[{id:root,text,generation:1}],exampleResources:[packet(id,bytes)],targetVersion:'3.0.4',destination:'file:///finite-example-output/'};
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));assert.equal(review.exampleOutputs.length,1);
 assert.deepEqual(Buffer.from(review.exampleOutputs[0].base64,'base64'),bytes);
 const output={root:review.outputRoot,snapshot:'cold-finite-examples',resources:review.outputs.map(value=>({...value,generation:0})),
  exampleResources:review.exampleOutputs.map(value=>packet(value.id,Buffer.from(value.base64,'base64'),Object.entries(JSON.parse(review.manifestText).resourceMappings).filter(([,path])=>path===value.path).map(([id])=>id)))};
 const checked=await evaluateSchemas(output);assert.equal(checked.complete,true,JSON.stringify(checked.findings));
 assert.equal(checked.serializedEvaluations.length,2);assert(checked.serializedEvaluations.every(value=>value.valid&&value.complete));
 assert.equal(input.resources[0].text,text);assert.deepEqual(Buffer.from(input.exampleResources[0].base64,'base64'),bytes);
});
