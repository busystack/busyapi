const {test}=require('node:test'),assert=require('node:assert/strict');
const {analyse,acquireSources,createGraph}=require('./dist/model.cjs');
const {evaluateSchemas}=require('./dist/schema_evaluation.cjs');
const {requestOperation}=require('./dist/execution.cjs');
const {planMigration}=require('./dist/migration.cjs');
const a='file:///entries/a.json',b='file:///entries/b.json',model='file:///entries/model.json';
for(const defect of ['none','id','dialect'])test(`a referenced Schema fragment inherits resource declarations without entering unrelated assertions: ${defect}`,async()=>{
 const resource={$id:'https://schemas.invalid/fragment',$schema:'https://json-schema.org/draft/2020-12/schema',
  allOf:[{type:'integer',enum:[7]},{$ref:'missing.json'}]};
 if(defect==='id')resource.$id='http://[';
 if(defect==='dialect')resource.$schema=7;
 const input={root:a,snapshot:'fragment-boundary-'+defect,resources:[
  {id:a,generation:1,text:JSON.stringify({openapi:'3.2.1',info:{title:'Fragment',version:'1'},paths:{},components:{schemas:{Use:{$ref:'model.json#/allOf/0'}}}})},
  {id:model,generation:1,text:JSON.stringify(resource)},
 ]};
 const before=input.resources.map(resource=>resource.text),graph=createGraph(input).graph;
 assert.equal(graph.isEntryUse(graph.scopeAs(model,'/allOf/0','schema')),true);
 assert.equal(graph.isEntryUse(graph.scopeAs(model,'','schema')),false);
 assert.equal(graph.isEntryUse(graph.scopeAs(model,'/allOf/1','schema')),false);
 const analysis=analyse(input),evaluated=await evaluateSchemas({...input,runtimeInstances:['7','0'].map(text=>({subject:'response-body',location:text,text,schema:{resource:a,pointer:'/components/schemas/Use'}}))});
 if(defect==='none'){
  assert.equal(analysis.complete,true,JSON.stringify(analysis.findings));
  assert.equal(evaluated.complete,true,JSON.stringify(evaluated.findings));
  assert.deepEqual(evaluated.runtimeEvaluations.map(value=>[value.complete,value.valid]),[[true,true],[true,false]]);
 }else{
  const code=defect==='id'?'reference.uri':'schema.dialect.malformed',pointer=defect==='id'?'/$id':'/$schema';
  for(const result of [analysis,evaluated])assert(result.findings.some(finding=>finding.resource===model&&finding.pointer===pointer&&finding.code===code&&finding.range[1]>finding.range[0]),JSON.stringify(result.findings));
  assert.deepEqual(evaluated.runtimeEvaluations.map(value=>[value.complete,value.valid]),[[false,false],[false,false]]);
 }
 assert.deepEqual(input.resources.map(resource=>resource.text),before);
});
test('reusing a capture retains late located Path Item family diagnostics',()=>{
 const entry=(version,paths)=>({openapi:version,info:{title:'Captured Path Item',version:'1'},paths});
 const input={root:a,snapshot:'late-family-issue',resources:[
  {id:a,generation:1,text:JSON.stringify(entry('3.0.4',{'/p':{$ref:'b.json#/paths/~1p'}}))},
  {id:b,generation:1,text:JSON.stringify(entry('3.1.2',{'/p':{get:{responses:{204:{description:'Empty'}}}}}))},
 ]};
 const context=createGraph(input),direct=analyse(input),reused=analyse(input,context);
 for(const result of [direct,reused]){
  assert.equal(result.complete,false);
  assert(result.findings.some(finding=>finding.code==='reference.family.unsupported'&&finding.resource===a&&finding.pointer==='/paths/~1p/$ref'&&finding.range[1]>finding.range[0]),JSON.stringify(result.findings));
 }
 assert.deepEqual(reused.findings,direct.findings);
});
function fixture(){
 const doc=(version,name)=>({openapi:version,info:{title:name,version:'1'},paths:{'/p':{get:{responses:{200:{description:'Value',content:{'application/json':{schema:{$ref:'#/components/schemas/Model'}}}}}}}},
  security:[{[name]:[]}],components:{schemas:{Model:{$ref:'model.json#/Value'}},securitySchemes:{[name]:{type:'apiKey',in:'header',name:'X-'+name}},examples:{
   Entry:{value:name},
  }}});
 return {root:a,snapshot:'entry-contexts',resources:[{id:a,text:JSON.stringify(doc('3.0.4','A')),generation:0},
  {id:b,text:JSON.stringify(doc('3.2.1','B')),generation:0},{id:model,text:'{"Value":{"type":"string","nullable":true}}',generation:0}]};
}
test('each captured entry retains native family, namespace and shared-fragment behavior without activating unrelated foreign branches',async()=>{
 const input=fixture(),original=input.resources.map(resource=>resource.text);
 for(const [root,nullable,name]of [[a,true,'A'],[b,false,'B']]){
  const packet={...input,root},graph=createGraph(packet).graph;
  assert.equal(graph.specifications.size,2,'All declaration and resource identities remain captured');
  assert.equal(graph.isEntryUse(graph.scopeAs(root,'/components/schemas/Model','schema')),true);
  assert.equal(graph.isEntryUse(graph.scopeAs(root===a?b:a,'/components/schemas/Model','schema')),false);
  const analysis=analyse(packet);assert.equal(analysis.status,'complete',JSON.stringify(analysis.findings));
  const plan=requestOperation({...packet,resource:root,pointer:'/paths/~1p/get'});
  assert.equal(plan.security.schemes[name].parameterName,'X-'+name);
  const evaluated=await evaluateSchemas({...packet,runtimeInstances:['null','"雪"','0'].map(text=>({subject:'response-body',location:text,text,schema:plan.responses[0].content[0].schema}))});
  assert.equal(evaluated.complete,true,JSON.stringify(evaluated.findings));assert.deepEqual(evaluated.runtimeEvaluations.map(value=>value.valid),[nullable,true,false]);
 }
 assert.deepEqual(input.resources.map(resource=>resource.text),original);
});
test('unused foreign failures remain active for their own root, explicit maintenance and whole-project migration',async()=>{
 const input=fixture(),foreign=JSON.parse(input.resources[1].text),pointer='/components/schemas/Bad';
 foreign.components.schemas.Bad={$ref:'missing.json'};input.resources[1].text=JSON.stringify(foreign);
 assert.equal(analyse(input).status,'complete');
 assert(analyse({...input,root:b}).findings.some(finding=>finding.resource===b&&finding.pointer===pointer+'/$ref'&&finding.code==='reference.unavailable'));
 const selected=createGraph({...input,occurrences:[{resource:b,pointer,kind:'schema'}]});
 assert(selected.graph.issues.some(issue=>issue.resource===b&&issue.pointer===pointer+'/$ref'));
 const review=await planMigration({...input,targetVersion:'3.2.1',destination:'file:///delivered/entries/'});
 assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);
 assert(review.problems.some(problem=>problem.resource===b&&problem.pointer===pointer+'/$ref'&&problem.code.startsWith('migration.validation.')));
});
test('complete identity discovery retains a referenced resource in a foreign document without activating its unrelated failures',async()=>{
 const input=fixture();input.resources[0].text=input.resources[0].text.replace('3.0.4','3.2.1');
 const primary=JSON.parse(input.resources[0].text),foreign=JSON.parse(input.resources[1].text),identity='https://schemas.invalid/known';
 primary.components.schemas.Model={$ref:identity};foreign.components.schemas.Target={$id:identity,type:'integer',enum:[7]};
 foreign.components.schemas.Bad={$ref:'missing.json'};
 input.resources[0].text=JSON.stringify(primary);input.resources[1].text=JSON.stringify(foreign);
 const graph=createGraph(input).graph,reference=graph.referenceAs(a,'/components/schemas/Model','$ref','schema');
 assert.equal(reference.resolution,'resolved');assert.equal(reference.targetResource,b);assert.equal(reference.targetPointer,'/components/schemas/Target');
 assert.equal(analyse(input).status,'complete',JSON.stringify(analyse(input).findings));
 const evaluated=await evaluateSchemas({...input,runtimeInstances:['7','0'].map(text=>({subject:'response-body',location:text,text,schema:{resource:a,pointer:'/components/schemas/Model'}}))});
 assert.equal(evaluated.complete,true,JSON.stringify(evaluated.findings));assert.deepEqual(evaluated.runtimeEvaluations.map(value=>value.valid),[true,false]);
 primary.components.schemas.Collision={$id:identity,type:'string'};input.resources[0].text=JSON.stringify(primary);
 const ambiguous=analyse(input);assert.notEqual(ambiguous.status,'complete');
 assert(ambiguous.findings.some(finding=>finding.resource===a&&finding.pointer==='/components/schemas/Model/$ref'&&finding.code==='reference.ambiguous'));
});

test('matching dynamic anchors in entered foreign resources remain available outside the immediate static path',async()=>{
 const primary={openapi:'3.1.2',info:{title:'Primary',version:'business'},paths:{},components:{schemas:{Use:{$ref:'b.json#/components/schemas/Start'}}}};
 const foreign={openapi:'3.1.2',info:{title:'Foreign',version:'business'},paths:{},components:{schemas:{
  Start:{$ref:'https://schemas.invalid/list'},ResourceAnchor:{$dynamicAnchor:'items',type:'string'},
  List:{$id:'https://schemas.invalid/list',type:'array',items:{$dynamicRef:'#items'},$defs:{items:{$dynamicAnchor:'items'}}},
  Unrelated:{$id:'https://schemas.invalid/unentered',$dynamicAnchor:'items',type:7},
  UnrelatedFailure:{$ref:'missing.json'},
 }}};
 const input={root:a,snapshot:'entered-dynamic-resource',resources:[{id:a,text:JSON.stringify(primary),generation:0},{id:b,text:JSON.stringify(foreign),generation:0}]};
 const graph=createGraph(input).graph;
 assert.equal(graph.isEntryUse(graph.scopeAs(b,'/components/schemas/ResourceAnchor','schema')),true);
 assert.equal(graph.isEntryUse(graph.scopeAs(b,'/components/schemas/Unrelated','schema')),false);
 assert.equal(analyse(input).status,'complete',JSON.stringify(analyse(input).findings));
 const result=await evaluateSchemas({...input,runtimeInstances:['["雪"]','[0]','[]','null'].map(text=>({subject:'response-body',location:text,text,schema:{resource:a,pointer:'/components/schemas/Use'}}))});
 assert.equal(result.complete,true,JSON.stringify(result.findings));assert.deepEqual(result.runtimeEvaluations.map(value=>value.valid),[true,false,true,false]);
 foreign.components.schemas.ResourceAnchor.type=7;input.resources[1].text=JSON.stringify(foreign);
 assert.notEqual(analyse(input).status,'complete','A dynamically callable matching anchor must retain its own invalid-schema diagnostic');
});

test('ordinary discovery stays in its entry while explicit migration capture discovers connected entry dependencies and examples',()=>{
 const primary={openapi:'3.1.2',info:{title:'Primary',version:'business'},paths:{},components:{examples:{Entry:{$ref:'b.json#/components/examples/Entry'}}}};
 const secondary={openapi:'3.1.2',info:{title:'Secondary',version:'business'},paths:{'/p':{post:{requestBody:{content:{'application/json':{
  schema:{$ref:'numbers.json#/Node'},examples:{Wire:{externalValue:'b.bin'}}}}},responses:{204:{description:'Empty'}}}}},components:{examples:{Entry:{value:{$ref:'literal-only.json'}}}}};
 const unrelated={openapi:'3.1.2',info:{title:'Stale dependency',version:'business'},paths:{},components:{examples:{Denied:{externalValue:'https://unapproved.invalid/secret'}}}};
 const input={root:a,snapshot:'entry-discovery',resources:[{id:a,text:JSON.stringify(primary),generation:0},
  {id:b,text:JSON.stringify(secondary),generation:0},{id:'file:///entries/stale.json',text:JSON.stringify(unrelated),generation:0}]};
 const ordinary=analyse(input);assert.equal(ordinary.status,'complete',JSON.stringify(ordinary.findings));assert.deepEqual(ordinary.externalExamples,[]);
 const captured=acquireSources({...input,captureEntries:[a]});assert.equal(captured.rootParsed,true,JSON.stringify(captured.findings));
 assert.deepEqual(analyse(input).references,ordinary.references,'Acquisition must not replace or mutate the native selected-entry projection');
 assert(!Object.hasOwn(captured,'operations'));assert(!Object.hasOwn(captured,'categories'));assert(!Object.hasOwn(captured,'authoring'));
 assert.deepEqual(captured.roots,[a,b]);
 assert(captured.references.some(reference=>reference.targetResource==='file:///entries/numbers.json'));
 assert(captured.externalExamples.some(request=>request.targetResource==='file:///entries/b.bin'));
 assert(!captured.externalExamples.some(request=>request.targetResource?.includes('unapproved.invalid')));
 assert(!captured.references.some(reference=>reference.targetResource?.includes('literal-only')));
 const independent={...input,resources:input.resources.map(resource=>resource.id===a?{...resource,text:JSON.stringify({...primary,components:{}})}:resource)};
 const configured=acquireSources({...independent,captureEntries:[a,b]});
 assert.deepEqual(configured.roots,[a,b],'Explicit configured roots do not need a forward link from the selected root');
 assert(configured.references.some(reference=>reference.targetResource==='file:///entries/numbers.json'));
 assert(configured.externalExamples.some(request=>request.targetResource==='file:///entries/b.bin'));
 assert(!configured.externalExamples.some(request=>request.targetResource?.includes('unapproved.invalid')));
});

test('an independent native schema does not activate a physical containing schema resource with another base or dialect',async()=>{
 const root='file:///entries/native.json',raw='file:///entries/response.json',pointer='/$defs/Response/content/application~1json/schema';
 const input={root,snapshot:'native-resource-entry',resources:[{id:root,text:JSON.stringify({openapi:'3.2.1',info:{title:'Native use',version:'1'},
  paths:{'/p':{get:{responses:{200:{$ref:'response.json#/$defs/Response'}}}}}}),generation:0},
  {id:raw,text:JSON.stringify({$id:'https://schemas.invalid/independent',$schema:'https://json-schema.org/draft/2020-12/schema',type:7,
   $defs:{Response:{description:'Native',content:{'application/json':{schema:{type:'integer',enum:[7]}}}}}}),generation:0}]};
 const graph=createGraph(input).graph;
 assert.equal(graph.isEntryUse(graph.scopeAs(raw,'','schema')),false);
 assert.equal(graph.isEntryUse(graph.scopeAs(raw,pointer,'schema')),true);
 const analysis=analyse(input);assert.equal(analysis.status,'complete',JSON.stringify(analysis.findings));
 const result=await evaluateSchemas({...input,runtimeInstances:['7','0'].map(text=>({subject:'response-body',location:text,text,schema:{resource:raw,pointer}}))});
 assert.equal(result.complete,true,JSON.stringify(result.findings));assert.deepEqual(result.runtimeEvaluations.map(value=>value.valid),[true,false]);
});

for(const version of ['3.0.4','3.1.2','3.2.1'])for(const format of ['json','yaml'])
test(`${version} ${format} an operationRef admits only its effective inherited inputs`,()=>{
 const YAML=require('yaml'),root='file:///inherited/a.'+format,library='file:///inherited/b.'+format;
 const parameter=(name,type)=>({name,in:'query',schema:{type}}),response={204:{description:'Empty'}};
 const values=[{openapi:version,info:{title:'Entry',version:'1'},paths:{},components:{links:{Use:{operationRef:'b.'+format+'#/paths/~1p/post'}}}},
  {openapi:version,info:{title:'Library',version:'1'},paths:{'/p':{servers:[{url:'https://api.invalid/v'}],parameters:[parameter('kept','integer'),parameter('overridden','string')],
   post:{parameters:[parameter('overridden','boolean')],responses:response},get:{responses:{200:{description:'Unentered',content:{'application/json':{schema:{type:'number'}}}}}}}}}];
 const input={root,snapshot:'effective-inputs',resources:values.map((value,index)=>({id:[root,library][index],generation:1,text:format==='json'?JSON.stringify(value):YAML.stringify(value)}))},
  original=input.resources.map(resource=>resource.text),graph=createGraph(input).graph;
 const entered=(pointer,kind)=>{const scope=graph.scopeAs(library,pointer,kind);assert(scope);return graph.isEntryUse(scope);};
 assert.equal(graph.operations().length,0);
 assert.equal(entered('/paths/~1p','path-item'),false);
 assert.equal(entered('/paths/~1p/post','operation'),true);
 assert.equal(entered('/paths/~1p/parameters/0','parameter'),true);
 assert.equal(entered('/paths/~1p/parameters/0/schema','schema'),true);
 assert.equal(entered('/paths/~1p/servers','server-array'),true);
 assert.equal(entered('/paths/~1p/parameters/1','parameter'),false);
 assert.equal(entered('/paths/~1p/parameters/1/schema','schema'),false);
 assert.equal(entered('/paths/~1p/get','operation'),false);
 assert.equal(entered('/paths/~1p/get/responses/200/content/application~1json/schema','schema'),false);
 assert.equal(analyse(input).status,'complete');
 assert.deepEqual(input.resources.map(resource=>resource.text),original);
});
