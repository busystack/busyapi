const {test}=require('node:test'),assert=require('node:assert/strict'),YAML=require('yaml');
const {planMigration}=require('./dist/migration.cjs'),{analyse,createGraph}=require('./dist/model.cjs');
const {evaluateSchemas}=require('./dist/schema_evaluation.cjs');
const {SourceDocument}=require('./dist/document.cjs');
for(const targetVersion of ['2.0','3.0.4'])for(const format of ['yaml','json'])test(`${format} local and covered unevaluated selections preserve original constraints in ${targetVersion}`,async()=>{
 const root='file:///unevaluated/api.'+format,inactive={patternProperties:{'.':{contains:{type:'integer'}}}};
 const additional={type:'integer',enum:['EXACT']},models={
  Object:{type:'object',properties:{known:{type:'string'},next:{$ref:'#/components/schemas/Object'}},unevaluatedProperties:additional},
  ObjectValue:{$ref:'#/components/schemas/Object/unevaluatedProperties'},
  Array:{type:'array',unevaluatedItems:{type:'integer'}},ArrayValue:{$ref:'#/components/schemas/Array/unevaluatedItems'},
  CoveredObject:{type:'object',properties:{known:{type:'string'}},additionalProperties:false,unevaluatedProperties:inactive},
  CoveredArray:{type:'array',items:{type:'integer'},unevaluatedItems:inactive},
  ClosedArray:{type:'array',items:false,unevaluatedItems:inactive},
  All:{contains:true,minContains:0,unevaluatedItems:inactive},
  OnlyString:{type:'string',unevaluatedProperties:inactive},OnlyObject:{type:'object',unevaluatedItems:inactive},
  Finite:{type:'object',propertyNames:{enum:['n','free']},patternProperties:{'^n$':{type:'integer'}},unevaluatedProperties:{type:'string'}},
  ...(targetVersion==='2.0'?{
   Tuple:{type:'array',prefixItems:[{type:'string'}],unevaluatedItems:additional,maxItems:3},TupleValue:{$ref:'#/components/schemas/Tuple/unevaluatedItems'},
   ClosedTuple:{type:'array',prefixItems:[{type:'string'}],unevaluatedItems:false},ClosedValue:{$ref:'#/components/schemas/ClosedTuple/unevaluatedItems'},
  }:{}),
 };
 const document={openapi:'3.2.1',info:{title:'Unevaluated owners',version:'1'},paths:{},components:{schemas:models},'x-literal':{additional,inactive}};
 const text=(format==='yaml'?'# Keep unevaluated aliases 雪\r\n'+YAML.stringify(document).replaceAll('\n','\r\n'):JSON.stringify(document))
  .replaceAll('"EXACT"','9007199254740993.00').replaceAll('EXACT','9007199254740993.00');
 const input={root,snapshot:'unevaluated-owners',resources:[{id:root,text,generation:1}],targetVersion,destination:'file:///unevaluated-output/'};
 const samples=['null','false','0','"雪"','{}','{"known":"雪","extra":9007199254740993.00}','{"known":"雪","extra":9007199254740992}',
  '{"next":{"extra":9007199254740993}}','{"n":1,"free":"雪"}','{"n":"1"}','{"free":1}','[]','[0,1]','["雪"]',
  '["雪",9007199254740993.00]','["雪",9007199254740992]','["雪",9007199254740993,9007199254740993]',
  '["雪",9007199254740993,9007199254740993,9007199254740993]','9007199254740993.00'];
 const outcomes=async(packet,prefix)=>{
  const outcomes=[];
  for(const name of Object.keys(models)){
   const result=await evaluateSchemas({...packet,runtimeInstances:samples.map(text=>({subject:'response-body',location:name+text,text,schema:{resource:packet.root,pointer:prefix+name}}))});
   assert.equal(result.complete,true,JSON.stringify([...result.findings,...result.runtimeFindings]));
   assert.equal(result.runtimeEvaluations.length,samples.length);assert(result.runtimeEvaluations.every(value=>value.complete));
   outcomes.push(...result.runtimeEvaluations.map(value=>value.valid));
  }
  return outcomes;
 };
 assert.equal(analyse(input).status,'complete');const before=await outcomes(input,'/components/schemas/');
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output={root:review.outputRoot,snapshot:'cold-unevaluated',resources:review.outputs.map(output=>({...output,generation:0}))};
 assert.equal(analyse(output).status,'complete');assert.deepEqual(await outcomes(output,targetVersion==='2.0'?'/definitions/':'/components/schemas/'),before);
 const graph=createGraph(output).graph,doc=graph.docs.get(output.root),prefix=targetVersion==='2.0'?'/definitions/':'/components/schemas/';
 assert.equal(doc.dataNode(prefix+'Object/unevaluatedProperties'),undefined);assert(doc.dataNode(prefix+'Object/additionalProperties'));
 assert(doc.dataNode(prefix+'Array/items'));assert.equal(doc.dataNode(prefix+'CoveredArray/unevaluatedItems'),undefined);
 if(targetVersion==='2.0'){
  assert.equal(doc.dataNode(prefix+'Tuple/items').children.size,3);assert.equal(doc.dataNode(prefix+'ClosedTuple/maxItems').value,1);
  const owner=graph.scopeAs(output.root,prefix+'TupleValue','schema');assert(owner&&graph.isEntryUse(owner),'The independent unevaluated value retains its actual native Schema program');
 }
 assert.equal(doc.dataJson('/x-literal'),new SourceDocument(text,root).dataJson('/x-literal'));
 assert.equal(input.resources[0].text,text);assert.deepEqual((await planMigration(input)).outputs,review.outputs);
});

// The retained, unmodified official suite supplies expected outcomes independently
// of BusyAPI's source evaluator. General annotation-dependent cases remain in
// the native conformance suite; these selected cases have the proved mapping.
const official=require('../../fixtures/json_schema_2020_12/unevaluatedProperties.json');
const mapped=new Set(['unevaluatedProperties true','unevaluatedProperties schema','unevaluatedProperties false',
 'unevaluatedProperties with adjacent properties','unevaluatedProperties with adjacent bool additionalProperties',
 'unevaluatedProperties with adjacent non-bool additionalProperties','non-object instances are valid']);
for(const targetVersion of ['2.0','3.0.4'])for(const fixture of official.filter(value=>mapped.has(value.description)))
test(`official unevaluated selection ${targetVersion}: ${fixture.description}`,async()=>{
 const root='file:///official-unevaluated/api.json',text=JSON.stringify({openapi:'3.1.2',info:{title:fixture.description,version:'1'},paths:{},components:{schemas:{Value:fixture.schema}}});
 const input={root,snapshot:'official-unevaluated',resources:[{id:root,text,generation:1}],targetVersion,destination:'file:///official-output/'};
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 for(const packet of [input,{root:review.outputRoot,snapshot:'cold-official',resources:review.outputs.map(output=>({...output,generation:0}))}]){
  const pointer=packet===input||targetVersion!=='2.0'?'/components/schemas/Value':'/definitions/Value';
  const result=await evaluateSchemas({...packet,runtimeInstances:fixture.tests.map(sample=>({subject:'response-body',location:sample.description,text:JSON.stringify(sample.data),schema:{resource:packet.root,pointer}}))});
  assert.equal(result.complete,true,JSON.stringify(result.findings));assert.deepEqual(result.runtimeEvaluations.map(value=>value.valid),fixture.tests.map(value=>value.valid));
 }
});
test('an identified unevaluated Schema with no independent ingress stays inactive behind complete additional-property coverage',async()=>{
 const root='file:///unevaluated-refusals/api.json',schema={additionalProperties:true,unevaluatedProperties:{$id:'independent',patternProperties:{'.':{type:'integer'}}}};
 const text=JSON.stringify({openapi:'3.2.1',info:{title:'Retain evaluation scope',version:'1'},paths:{},components:{schemas:{Value:schema}}});
 const input={root,snapshot:'unevaluated-refusal',resources:[{id:root,text,generation:1}],targetVersion:'3.0.4',destination:'file:///not-published/'};
 const samples=['null','false','0','"雪"','[]','{}','{"n":"bad"}'],source=createGraph(input).graph,
  inactive=source.scopeAs(root,'/components/schemas/Value/unevaluatedProperties','schema');assert(inactive);
 assert(!source.entryReferences().some(reference=>reference.kind==='schema'&&reference.targetResource===inactive.resource&&reference.targetPointer===inactive.pointer));
 const outcomes=async packet=>{
  assert.equal(analyse(packet).status,'complete');
  const result=await evaluateSchemas({...packet,runtimeInstances:samples.map(text=>({subject:'response-body',location:text,text,schema:{resource:packet.root,pointer:'/components/schemas/Value'}}))});
  assert.equal(result.complete,true,JSON.stringify([...result.findings,...result.runtimeFindings]));
  assert.equal(result.runtimeEvaluations.length,samples.length);assert(result.runtimeEvaluations.every(value=>value.complete));
  return result.runtimeEvaluations.map(value=>value.valid);
 };
 assert.deepEqual(await outcomes(input),Array(samples.length).fill(true));
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const cold={root:review.outputRoot,snapshot:'cold-inactive-identified-U',resources:review.outputs.map(output=>({...output,generation:0}))};
 assert.deepEqual(await outcomes(cold),Array(samples.length).fill(true));
 const delivered=createGraph(cold).graph;assert.equal(delivered.operations().length,0);
 assert(delivered.entryReferences().every(reference=>reference.resolution==='resolved'));
 assert(!delivered.entryReferences().some(reference=>reference.kind==='schema'&&reference.targetResource&&reference.targetPointer!==undefined&&
  delivered.scopeAs(reference.targetResource,reference.targetPointer,'schema')?.base===inactive.base),'Retiring a never-applied U does not manufacture an independent reference to its resource');
 assert.equal(input.resources[0].text,text);
});

test('unresolved positional coverage and independently identified unsupported schemas retain specific blockers',async()=>{
 const root='file:///unevaluated-refusals/api.json';
 for(const [index,schema] of [
  {anyOf:[{prefixItems:[{type:'integer'}]},{contains:{type:'string'}}],unevaluatedItems:{type:'string'}},
  {additionalProperties:true,unevaluatedProperties:{$id:'independent',patternProperties:{'.':{type:'integer'}}}},
 ].entries()){
  const text=JSON.stringify({openapi:'3.2.1',info:{title:'Retain evaluation scope',version:'1'},paths:{},components:{schemas:{Value:schema,
   ...(index===1?{Independent:{$ref:'#/components/schemas/Value/unevaluatedProperties'}}:{})}}});
  const input={root,snapshot:'unevaluated-refusal',resources:[{id:root,text,generation:1}],targetVersion:'3.0.4',destination:'file:///not-published/'};
  if(index===1){
   const graph=createGraph(input).graph,edge=graph.referenceAs(root,'/components/schemas/Independent','$ref','schema');
   assert.equal(edge.resolution,'resolved');assert.equal(edge.targetResource,root);assert.equal(edge.targetPointer,'/components/schemas/Value/unevaluatedProperties');
   const checked=await evaluateSchemas({...input,runtimeInstances:['{"n":1}','{"n":"bad"}'].map(text=>({subject:'response-body',location:text,text,schema:{resource:root,pointer:'/components/schemas/Independent'}}))});
   assert.equal(checked.complete,true,JSON.stringify(checked.findings));assert(checked.runtimeEvaluations.every(value=>value.complete));
   assert.deepEqual(checked.runtimeEvaluations.map(value=>value.valid),[true,false]);
  }
  const review=await planMigration(input);assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);
  assert(review.problems.some(problem=>problem.reason==='implementation'&&['migration.schema.unevaluatedProperties','migration.schema.unevaluatedItems','migration.schema.patternProperties'].includes(problem.code)));
  assert.equal(input.resources[0].text,text);
 }
});

const {assertB03}=require('./migration_b03_fixture.cjs');
for(const targetVersion of ['2.0','3.0.4'])for(const format of ['yaml','json'])
test(`${format} ${targetVersion} allOf and static references contribute evaluated properties without changing U metadata`,async()=>{
 await assertB03({targetVersion,format,schema:{properties:{next:{$ref:'#/components/schemas/Value'}},
  allOf:[{$ref:'#/components/schemas/Known'}],unevaluatedProperties:{type:'integer',enum:['EXACT'],description:'Only unevaluated values'}},
  models:{Known:{properties:{n:{type:'string',title:'Known value'}}}},independent:'unevaluatedProperties',samples:[
   'null','[]','{}','{"n":"雪"}','{"n":1}','{"extra":9007199254740993.00}','{"extra":9007199254740992}',
   '{"n":"雪","extra":9007199254740993,"next":{"n":"雪"}}',
  ]});
});
for(const applicator of ['anyOf','oneOf'])for(const format of ['yaml','json'])
test(`${format} ${applicator} only successful branches contribute evaluated names`,async()=>{
 await assertB03({format,schema:{[applicator]:[
  {required:['a'],properties:{a:{type:'integer',description:'A value'}}},
  {required:['b'],properties:{b:{type:'string',description:'B value'}}},
 ],unevaluatedProperties:{type:'boolean',title:'Remaining value'}},independent:'unevaluatedProperties',samples:[
  '{}','null','{"a":1}','{"b":"雪"}','{"a":1,"b":"雪"}','{"a":1,"b":false}','{"a":1,"b":2}','{"b":"雪","extra":true}',
 ]});
});
for(const format of ['yaml','json'])test(`${format} conditionals select both assertions and their annotation coverage`,async()=>{
 await assertB03({format,schema:{if:{properties:{kind:{const:'a',description:'Successful predicate'}}},
  then:{properties:{a:{type:'integer',title:'Then value'}}},else:{properties:{b:{type:'string',title:'Else value'}}},
  unevaluatedProperties:{type:'boolean',description:'U value'}},independent:'unevaluatedProperties',samples:[
  'null','{}','{"kind":"a","a":1}','{"kind":"a","b":true}','{"kind":"a","b":"bad"}',
  '{"kind":false,"b":"雪"}','{"kind":"other","b":"雪"}','{"a":1,"b":false}',
 ]});
});
for(const format of ['yaml','json'])test(`${format} contains partitions evaluated and remaining item values at arbitrary lengths`,async()=>{
 await assertB03({format,schema:{contains:{type:'integer',description:'Matched item'},minContains:0,
  unevaluatedItems:{type:'string',description:'Remaining item'}},independent:'unevaluatedItems',samples:[
  'null','{}','[]','[1]','["雪"]','[1,"雪",2,"tail"]','[1,false]','[false]',
  '['+Array.from({length:65},(_,index)=>index%2?'"雪"':index).join(',')+']',
 ],expected:[true,true,true,true,true,true,false,false,true]});
});
for(const applicator of ['anyOf','oneOf'])test(`${applicator} successful whole-array branches control item coverage`,async()=>{
 await assertB03({schema:{[applicator]:[
  {contains:{type:'integer',title:'Integer match'}},{contains:{type:'string',title:'String match'}},
 ],unevaluatedItems:{type:'boolean',description:'Remaining item'}},independent:'unevaluatedItems',samples:[
  'null','{}','[]','[1]','["雪"]','[1,"雪"]','[1,true]','[1,{}]','[true]',
 ]});
});
test('referenced all-item coverage retires the formerly refused inactive unevaluated assertion',async()=>{
 await assertB03({schema:{allOf:[{items:{type:'integer'}}],unevaluatedItems:{title:'Retain this owner'}},
  independent:'unevaluatedItems',samples:['null','[]','[1]','["bad"]','"independent"']});
});
for(const format of ['yaml','json'])test(`${format} Swagger projects a composed positional unevaluated tail through the original finite bound`,async()=>{
 await assertB03({format,targetVersion:'2.0',schema:{allOf:[{$ref:'#/components/schemas/Prefix'}],maxItems:3,
  unevaluatedItems:{type:'string',description:'Selected positional tail'}},
  models:{Prefix:{prefixItems:[{type:'integer',title:'First value'}]}},independent:'unevaluatedItems',samples:[
   'null','[]','[1]','[1,"雪"]','[1,"雪","tail"]','[1,2]','["bad"]','[1,"雪","tail","overflow"]',
  ],expected:[true,true,true,true,true,false,false,false]});
});
for(const format of ['yaml','json'])test(`${format} fixed dynamic references contribute their captured property coverage`,async()=>{
 await assertB03({format,schema:{$dynamicRef:'#known',unevaluatedProperties:{type:'boolean',description:'Dynamic remaining value'}},
  models:{Known:{$dynamicAnchor:'known',properties:{n:{type:'integer',description:'Dynamic known value'}}}},
  independent:'unevaluatedProperties',samples:['null','{}','{"n":1}','{"n":false}','{"n":1,"extra":true}','{"n":1,"extra":2}'],
  expected:[true,true,true,false,true,false]});
});
for(const format of ['yaml','json'])test(`${format} a composed inline prefix and equal unevaluated tail share one homogeneous metadata application`,async()=>{
 await assertB03({format,schema:{allOf:[{prefixItems:[{type:'integer',description:'One value annotation'}]}],
  unevaluatedItems:{type:'integer',description:'One value annotation'}},independent:'unevaluatedItems',samples:[
   'null','[]','[1]','[1,2]','[1,2,3,4,5]','[1,"bad"]','["bad"]',
  ],expected:[true,true,true,true,true,false,false]});
});
test('a finite composed tuple folds the complete unevaluated assertion under its original bound',async()=>{
 await assertB03({schema:{type:'array',maxItems:2,allOf:[{prefixItems:[{enum:[1,2]},{type:'boolean'}]}],unevaluatedItems:false},
  independent:'unevaluatedItems',samples:['null','[]','[1]','[2,true]','[1,false]','[3]','[1,2]','[1,true,0]'],
  expected:[false,true,true,true,true,false,false,false]});
});
const composedOfficial=new Set(['unevaluatedProperties with nested properties','unevaluatedProperties with nested additionalProperties',
 'unevaluatedProperties with nested unevaluatedProperties','unevaluatedProperties with anyOf','unevaluatedProperties with oneOf',
 'unevaluatedProperties with not','unevaluatedProperties with if/then/else','unevaluatedProperties with if/then/else, then not defined',
 'unevaluatedProperties with if/then/else, else not defined','unevaluatedProperties with dependentSchemas',
 'unevaluatedProperties with boolean schemas','unevaluatedProperties with $ref','unevaluatedProperties before $ref',
 "unevaluatedProperties can't see inside cousins","unevaluatedProperties can't see inside cousins (reverse order)",
 'unevaluatedProperties not affected by propertyNames','unevaluatedProperties can see annotations from if without then and else']);
const unprovedOfficial=new Map([
 ['unevaluatedProperties not affected by propertyNames',['migration.schema.propertyNames']],
 ['unevaluatedProperties can see annotations from if without then and else',['migration.schema.patternProperties','migration.schema.unevaluatedProperties']],
]);
for(const fixture of official.filter(value=>composedOfficial.has(value.description)))
test(`official native annotation coverage and 3.0 conversion disposition: ${fixture.description}`,async()=>{
 await assertB03({schema:{...fixture.schema,$id:'https://schemas.invalid/unevaluated/value'},samples:fixture.tests.map(value=>JSON.stringify(value.data)),
  expected:fixture.tests.map(value=>value.valid),blockedBy:unprovedOfficial.get(fixture.description)});
});
