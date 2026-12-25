const {test}=require('node:test'),assert=require('node:assert/strict'),YAML=require('yaml');
const {analyse,createGraph}=require('./dist/model.cjs');
const {planMigration}=require('./dist/migration.cjs');
const {evaluateSchemas}=require('./dist/schema_evaluation.cjs');
const {referenceChoices}=require('./dist/reference_choices.cjs');
const {SourceDocument}=require('./dist/document.cjs');

function material(graph,resource,pointer){
 const seen=new Set();
 for(let work=0;work<128;work++){
  const key=JSON.stringify([resource,pointer]);assert(!seen.has(key),'Material forwarding must not introduce a cycle');seen.add(key);
  const reference=graph.referenceAs(resource,pointer,'$ref','schema');
  if(!reference)return {resource,pointer,value:graph.docs.get(resource).dataNode(pointer).value};
  assert.equal(reference.resolution,'resolved');resource=reference.targetResource;pointer=reference.targetPointer;
 }
 assert.fail('Material forwarding must remain bounded');
}
const cold=review=>({root:review.outputRoot,snapshot:'cold-model-resources',resources:review.outputs.map(output=>({id:output.id,text:output.text,generation:0}))});
async function evaluations(packet,pointer,texts){
 const result=await evaluateSchemas({...packet,runtimeInstances:texts.map(text=>({subject:'response-body',location:'application/json',text,schema:{resource:packet.root,pointer}}))});
 assert.equal(result.complete,true,JSON.stringify(result.findings));return result.runtimeEvaluations.map(value=>value.valid);
}
function choices(packet,at){
 return referenceChoices({...packet,resource:at.resource,pointer:at.pointer+'/discriminator',contextKind:'discriminator',keyword:'defaultMapping',query:''});
}

for(const format of ['yaml','json'])test(`${format} whole identified discriminator models retain anonymous entry owners and native choices`,async()=>{
 const ids=['a','b','models'].map(name=>'file:///model-resources/'+name+'.'+format);
 const entry=(version,name)=>({openapi:version,info:{title:name,version:'1'},paths:{},components:{schemas:{
  Base:{$ref:'models.'+format+'#/Node'},Dog:{allOf:[{$ref:'#/components/schemas/Base'}],'x-entry':name},
 }}});
 const model={$id:'https://schemas.invalid/model',type:'object',required:['kind'],properties:{kind:{type:'string'},n:{type:'integer'},child:{$id:'child',type:'integer'}},
  discriminator:{propertyName:'kind',mapping:{chosen:'Dog'}}};
 const values=[entry('3.2.1','First'),entry('3.1.2','Second'),{Node:model,'x-literal':{$id:'data-only',$ref:'not-a-reference',zero:0,flag:false,empty:'',text:'雪'}}];
 const resources=values.map((value,index)=>({id:ids[index],text:format==='yaml'?'# Keep model 雪\r\n'+YAML.stringify(value).replaceAll('\n','\r\n'):JSON.stringify(value),generation:index+1}));
 const input={root:ids[0],snapshot:'whole-model-'+format,resources,targetVersion:'3.2.1',destination:'file:///model-output/'},before=resources.map(resource=>resource.text);
 const texts=['{"kind":"chosen","n":0}','{"kind":"unknown","n":0}','{"kind":"chosen","n":false}','{}','{"kind":"chosen","child":0}','{"kind":"chosen","child":false}'];
 const expected=[true,true,false,false,true,false];
 for(const root of ids.slice(0,2))assert.deepEqual(await evaluations({...input,root},'/components/schemas/Base',texts),expected);
 const sourceGraph=createGraph(input).graph,sourceChoices=choices(input,material(sourceGraph,input.root,'/components/schemas/Base'));
 assert.equal(sourceChoices.complete,true);assert.deepEqual(sourceChoices.entries.filter(value=>value.role==='component'&&value.target.resource===input.root).map(value=>value.label),['Dog']);
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output=cold(review);
 for(const [index,entry]of ['First','Second'].entries()){
  const packet={...output,root:review.changes.find(change=>change.resource===ids[index]).destination},graph=createGraph(packet).graph;
  assert.equal(analyse(packet).status,'complete');assert.deepEqual(await evaluations(packet,'/components/schemas/Base',texts),expected);
  const at=material(graph,packet.root,'/components/schemas/Base');
  const child=material(graph,at.resource,at.pointer+'/properties/child'),embedded=graph.scopeAs(child.resource,child.pointer,'schema');assert.equal(embedded.resourcePointer,embedded.pointer);
  assert.equal(graph.docs.get(embedded.resource).dataNode(embedded.pointer).value.type,'integer');
  const binding=graph.referenceAs(at.resource,at.pointer+'/discriminator/mapping','chosen','schema')??graph.references.find(reference=>reference.resource===at.resource&&reference.pointer===at.pointer+'/discriminator/mapping'&&reference.keyword==='chosen');
  assert(binding);assert.equal(binding.resolution,'resolved');assert.equal(graph.docs.get(binding.targetResource).dataNode(binding.targetPointer).value['x-entry'],entry);
  const page=choices(packet,at);assert.equal(page.complete,true);assert.deepEqual(page.entries.filter(value=>value.role==='component'&&value.target.resource===packet.root).map(value=>value.label),['Dog']);
 }
 assert.deepEqual(resources.map(resource=>resource.text),before);assert.deepEqual((await planMigration(input)).outputs,review.outputs);
 const original=review.outputs.find(output=>output.id===review.changes.find(change=>change.resource===ids[2]).destination);
 assert.equal(new SourceDocument(original.text,original.id).dataJson('/x-literal'),new SourceDocument(before[2],ids[2]).dataJson('/x-literal'));
});

for(const value of [true,false])test(`boolean resource ${value} retains its value and anonymous discriminator choices across entries`,async()=>{
 const ids=['file:///boolean-model/a.json','file:///boolean-model/b.json','file:///boolean-model/choice.json'];
 const entry=version=>({openapi:version,info:{title:'Boolean choice',version:'1'},paths:{},components:{schemas:{
  Choice:{$ref:'choice.json'},Other:{type:'object',properties:{kind:{const:'Other'}}},
  Select:{type:'object',required:['kind'],properties:{kind:{type:'string'}},discriminator:{propertyName:'kind'},oneOf:[{$ref:'#/components/schemas/Choice'},{$ref:'#/components/schemas/Other'}]},
 }}});
 const input={root:ids[0],snapshot:'boolean-model-'+value,targetVersion:'3.2.1',destination:'file:///boolean-output/',resources:[entry('3.2.1'),entry('3.1.2'),value].map((value,index)=>({id:ids[index],text:JSON.stringify(value),generation:1}))};
 const expected=[value,!value,false],texts=['{"kind":"Choice"}','{"kind":"Other"}','{}'];
 for(const root of ids.slice(0,2))assert.deepEqual(await evaluations({...input,root},'/components/schemas/Select',texts),expected);
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output=cold(review);
 for(const id of ids.slice(0,2)){
  const packet={...output,root:review.changes.find(change=>change.resource===id).destination},graph=createGraph(packet).graph;
  assert.equal(analyse(packet).status,'complete');assert.deepEqual(await evaluations(packet,'/components/schemas/Select',texts),expected);
  const at=material(graph,packet.root,'/components/schemas/Choice');assert.equal(at.value,value);
  const page=choices(packet,{resource:packet.root,pointer:'/components/schemas/Select'});assert.equal(page.complete,true);assert.equal(page.count,2);
  assert.equal(page.entries.filter(choice=>choice.target.resource===at.resource&&choice.target.pointer===at.pointer).length,1);
 }
 assert.equal(input.resources[2].text,JSON.stringify(value));
});

test('a foreign literal schema resource retains its captured family, recursive identity and original data',async()=>{
 const ids=['file:///literal-model/a.yaml','file:///literal-model/b.yaml'];
 const schema={$id:'https://schemas.invalid/recursive',$ref:'#/$defs/Node',$defs:{Node:{$dynamicAnchor:'node',type:'object',required:['n'],properties:{n:{type:'integer',minimum:0},child:{$dynamicRef:'#node'}},description:'[Guide](./node.md)'}}};
 const first={openapi:'3.2.1',info:{title:'First',version:'1'},paths:{},components:{schemas:{Value:{$ref:'b.yaml#/components/examples/Payload/value'},Dictionary:{$ref:'b.yaml#/components/schemas'}}}};
 const second={openapi:'3.1.2',info:{title:'Second',version:'1'},paths:{},components:{examples:{Payload:{value:schema}},schemas:{Value:{$ref:'#/components/examples/Payload/value'}}}};
 const input={root:ids[0],snapshot:'foreign-literal-model',targetVersion:'3.2.1',destination:'file:///literal-output/',resources:[first,second].map((value,index)=>({id:ids[index],text:'# Keep literal 雪\r\n'+YAML.stringify(value).replaceAll('\n','\r\n'),generation:1}))};
 const before=input.resources.map(resource=>resource.text),texts=['{"n":0,"child":{"n":1}}','{"n":0,"child":{"n":-1}}','{"n":"0"}'];
 for(const root of ids)assert.deepEqual(await evaluations({...input,root},'/components/schemas/Value',texts),[true,false,false]);
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));const output=cold(review);
 for(const id of ids){
  const packet={...output,root:review.changes.find(change=>change.resource===id).destination};
  assert.equal(analyse(packet).status,'complete');assert.deepEqual(await evaluations(packet,'/components/schemas/Value',texts),[true,false,false]);
  const graph=createGraph(packet).graph;assert.equal(graph.identities.get(schema.$id).length,1);
  const dynamic=graph.entryReferences().filter(reference=>reference.keyword==='$dynamicRef');assert.equal(dynamic.length,1);assert.equal(dynamic[0].dynamic.candidates.length,1);
 }
 const destination=review.changes.find(change=>change.resource===ids[1]).destination,graph=createGraph(output).graph;
 const dictionary=material(graph,output.root,'/components/schemas/Dictionary');assert.deepEqual(JSON.parse(JSON.stringify(dictionary.value)),second.components.schemas);
 const original=graph.docs.get(destination);assert.equal(original.dataJson('/components/examples/Payload/value'),createGraph(input).graph.docs.get(ids[1]).dataJson('/components/examples/Payload/value'));
 assert.deepEqual(input.resources.map(resource=>resource.text),before);
});

for(const format of ['yaml','json'])for(const version of ['2.0','3.0.4'])test(`${version} ${format} legacy cross-family literal-model references retain native behavior and located refusal`,async()=>{
 const swagger=version==='2.0',ids=['a','b'].map(name=>'file:///restricted-model/'+name+'.'+format);
 const pointer=swagger?'/definitions/Data/default':'/components/examples/Payload/value';
 const base={type:'object',required:swagger?['n']:['n','kind'],properties:{n:{type:'integer',enum:[0,2]},next:{$ref:'#'+pointer},
  ...(swagger?{}:{kind:{type:'string'}})},description:'[Guide](./guide.md)',...(swagger?{}:{discriminator:{propertyName:'kind',mapping:{chosen:'Dog'}}})};
 const first={openapi:'3.2.1',info:{title:'First',version:'1'},paths:{},components:{schemas:{Base:{$ref:'b.'+format+'#'+pointer},
  ...(swagger?{}:{Dog:{allOf:[{$ref:'#/components/schemas/Base'}],'x-entry':'First'}})}}};
 const second={...(swagger?{swagger:version}:{openapi:version}),info:{title:'Second',version:'1'},paths:{},...(swagger?{
  host:'api.invalid',schemes:['https'],definitions:{Data:{default:base},Base:{$ref:'#'+pointer}},
 }:{components:{examples:{Payload:{value:base}},schemas:{Base:{$ref:'#'+pointer},Dog:{allOf:[{$ref:'#/components/schemas/Base'}],'x-entry':'Second'}}}})};
 const input={root:ids[0],snapshot:'restricted-model-'+version+format,targetVersion:'3.2.1',destination:'file:///restricted-output/',resources:[first,second].map((value,index)=>({id:ids[index],text:format==='yaml'?'# Keep restricted 雪\r\n'+YAML.stringify(value).replaceAll('\n','\r\n'):JSON.stringify(value),generation:1}))};
 const before=input.resources.map(resource=>resource.text),texts=swagger?['{"n":0,"next":{"n":2}}','{"n":1}','{"n":0,"next":{"n":false}}','null']:
  ['{"n":0,"kind":"chosen","next":{"n":2,"kind":"chosen"}}','{"n":1,"kind":"chosen"}','{"n":0,"kind":"unknown"}','{"n":0}'];
 const expected=swagger?[true,false,false,false]:[true,false,true,false];
 assert.deepEqual(await evaluations({...input,root:ids[1]},swagger?'/definitions/Base':'/components/schemas/Base',texts),expected);
 const checked=await evaluateSchemas(input);
 assert.equal(checked.complete,false);assert(checked.findings.some(finding=>finding.code==='reference.family.unsupported'&&finding.resource===ids[0]&&finding.range[1]>finding.range[0]));
 const review=await planMigration(input);assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);assert.deepEqual(review.changes,[]);
 assert(review.problems.some(problem=>problem.code==='migration.validation.reference.family.unsupported'&&problem.reason==='unavailable-proof'&&problem.resource===ids[0]&&problem.range[1]>problem.range[0]),JSON.stringify(review.problems));
 assert.deepEqual(input.resources.map(resource=>resource.text),before);
});

test('implicit allOf model names seed shared ownership even without explicit mapping fields',async()=>{
 const ids=['a','b','models'].map(name=>'file:///implicit-model/'+name+'.json');
 const entry=name=>({openapi:'3.0.4',info:{title:name,version:'1'},paths:{},components:{schemas:{
  Base:{$ref:'models.json#/Node'},[name]:{allOf:[{$ref:'#/components/schemas/Base'}],'x-entry':name},
 }}});
 const model={type:'object',required:['kind'],properties:{kind:{type:'string'}},discriminator:{propertyName:'kind'}};
 const input={root:ids[0],snapshot:'implicit-model-owners',targetVersion:'3.2.1',destination:'file:///implicit-output/',resources:[entry('Dog'),entry('Cat'),{Node:model}].map((value,index)=>({id:ids[index],text:JSON.stringify(value),generation:1}))};
 const texts=['{"kind":"Dog"}','{"kind":"Cat"}','{"kind":"unknown"}','{}'];
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));const output=cold(review);
 for(const [index,name]of ['Dog','Cat'].entries()){
  assert.deepEqual(await evaluations({...input,root:ids[index]},'/components/schemas/Base',texts),[true,true,true,false]);
  const packet={...output,root:review.changes.find(change=>change.resource===ids[index]).destination},graph=createGraph(packet).graph;
  assert.deepEqual(await evaluations(packet,'/components/schemas/Base',texts),[true,true,true,false]);
  const at=material(graph,packet.root,'/components/schemas/Base');
  assert.deepEqual(Object.fromEntries(Object.entries(at.value.discriminator).filter(([field])=>field!=='mapping')),{propertyName:'kind'});
  if(at.value.discriminator.mapping!==undefined){
   assert.deepEqual(Object.keys(at.value.discriminator.mapping).sort(),['Base',name].sort(),'Explicit spellings retain exactly the original native implicit names');
   for(const label of ['Base',name]){
    const reference=graph.references.find(reference=>reference.connection==='discriminator'&&reference.resource===at.resource&&reference.pointer===at.pointer+'/discriminator/mapping'&&reference.keyword===label);
    assert(reference);assert.equal(reference.resolution,'resolved');
    const actual=material(graph,reference.targetResource,reference.targetPointer),expected=material(graph,packet.root,'/components/schemas/'+label);
    assert.deepEqual([actual.resource,actual.pointer],[expected.resource,expected.pointer],label+' retains its actual native component target');
   }
  }
  const page=choices(packet,at);assert.equal(page.complete,true);assert.deepEqual(page.entries.filter(value=>value.role==='component'&&value.target.resource===packet.root).map(value=>value.label),[name]);
 }
});

for(const extra of [true,{type:'integer'}])test(`unrelated shared ${typeof extra==='boolean'?'boolean':'object'} schemas do not split a literal resource frame`,async()=>{
 const ids=['file:///model-local/a.json','file:///model-local/b.yaml','file:///model-local/extra.json'];
 const literal={$id:'https://schemas.invalid/recursive',$ref:'#/$defs/Node',$defs:{Node:{$dynamicAnchor:'node',type:'object',required:['n'],
  properties:{n:{type:'integer',minimum:0},child:{$dynamicRef:'#node'}}}}};
 const entry=version=>({openapi:version,info:{title:version,version:'1'},paths:{},components:{schemas:{
  Literal:{$ref:'b.yaml#/components/examples/Payload/value'},Extra:{$ref:'extra.json'},
 }}});
 const second=entry('3.1.2');second.components.examples={Payload:{value:literal}};
 const input={root:ids[0],snapshot:'resource-local-role-reuse',targetVersion:'3.2.1',destination:'file:///model-local-output/',resources:[entry('3.2.1'),second,extra].map((value,index)=>({
  id:ids[index],text:(index===1?'\ufeff# Keep source 雪\r\n':'')+JSON.stringify(value)+'\r\n',generation:1,
 }))};
 const before=input.resources.map(resource=>resource.text),source=new SourceDocument(before[1],ids[1]);
 const texts=['{"n":0,"child":{"n":1}}','{"n":0,"child":{"n":-1}}','{"n":"0"}'];
 for(const root of ids.slice(0,2))assert.deepEqual(await evaluations({...input,root},'/components/schemas/Literal',texts),[true,false,false]);
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output=cold(review);
 for(const root of ids.slice(0,2)){
  const destination=review.changes.find(change=>change.resource===root).destination,packet={...output,root:destination};
  assert.equal(analyse(packet).complete,true);assert.deepEqual(await evaluations(packet,'/components/schemas/Literal',texts),[true,false,false]);
 }
 const target=review.changes.find(change=>change.resource===ids[1]).destination,doc=createGraph({...output,root:target}).graph.docs.get(target);
 assert.equal(doc.dataJson('/components/examples/Payload/value'),source.dataJson('/components/examples/Payload/value'));
 assert.deepEqual(input.resources.map(resource=>resource.text),before);
 const moved='file:///model-local-moved/';
 const relocated={...output,root:new URL(review.entry,moved).href,resources:review.outputs.map(file=>({id:new URL(file.path,moved).href,text:file.text,generation:0}))};
 assert.equal(analyse(relocated).complete,true);assert.deepEqual(await evaluations(relocated,'/components/schemas/Literal',texts),[true,false,false]);
});
