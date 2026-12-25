const {test}=require('node:test');
const assert=require('node:assert/strict');
const YAML=require('yaml');
const {planMigration}=require('./dist/migration.cjs');
const {analyse,acquireSources,createGraph}=require('./dist/model.cjs');
const {evaluateSchemas}=require('./dist/schema_evaluation.cjs');
const {SourceDocument}=require('./dist/document.cjs');
const {resolveUri,documentUriBase}=require('./dist/reference_graph.cjs');

const render=(value,format)=>(format==='json'?JSON.stringify(value):'# Keep identity comments 雪\r\n'+YAML.stringify(value).replaceAll('\n','\r\n'))
    .replaceAll('"EXACT"','9007199254740993.000').replaceAll('EXACT','9007199254740993.000')+'\r\n';

function acquirePublished(root,available,mappings={}){
    const loaded=new Map([[root,available.get(root)]]);assert(loaded.get(root));
    for(let step=0;step<128;step++){
        const packet={root,snapshot:'published-closure-'+step,resources:[...loaded.values()]};let changed=false;
        for(const reference of acquireSources(packet).references)for(const id of [reference.targetResource,...reference.candidateResources??[]]){
            const physical=available.has(id)?id:mappings[id]&&new URL(mappings[id],root).href;
            if(physical&&available.has(physical)&&!loaded.has(physical)){loaded.set(physical,available.get(physical));changed=true;}
        }
        if(!changed)return packet;
    }
    assert.fail('Published dependency acquisition exceeds its bound');
}

for(const format of ['yaml','json'])test(`${format} a separate root Schema identity is acquired through published physical references without a manifest`,async()=>{
    const root='file:///identity/discovery/api.'+format,logical='https://contracts.invalid/model';
    const value={openapi:'3.2.1',$self:'https://contracts.invalid/api',info:{title:'Physical discovery',version:'1'},
        paths:{'/value':{get:{responses:{200:{description:'Value',content:{'application/json':{schema:{$ref:'model'}}}}}}}},
        components:{schemas:{Model:{$id:'model',type:'string',enum:['café']}}}};
    const text=render(value,format),input={root,snapshot:'physical-discovery',targetVersion:'3.1.2',destination:'file:///identity/discovery-reviewed/',resources:[{id:root,text,generation:1}]};
    const instances=async packet=>{
        const checked=await evaluateSchemas({...packet,runtimeInstances:['"café"','"other"','0'].map(text=>({subject:'response-body',location:'application/json',text,
            schema:{resource:packet.root,pointer:'/paths/~1value/get/responses/200/content/application~1json/schema'}}))});
        assert.equal(checked.complete,true,JSON.stringify(checked.findings));assert.equal(checked.runtimeEvaluations.length,3);
        assert(checked.runtimeEvaluations.every(value=>value.complete));return checked.runtimeEvaluations.map(value=>value.valid);
    };
    assert.deepEqual(await instances(input),[true,false,false]);
    const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
    const moved='file:///identity/discovery-moved/',entry=new URL(review.entry,moved).href;
    const available=new Map(review.outputs.map(output=>{const id=new URL(output.path,moved).href;return [id,{id,text:output.text,generation:0}];}));
    const acquired=acquirePublished(entry,available);assert.equal(analyse(acquired).status,'complete',JSON.stringify(analyse(acquired).findings));
    assert(acquired.resources.every(resource=>resource.aliases===undefined));assert.deepEqual(await instances(acquired),[true,false,false]);
    const graph=createGraph(acquired).graph,owners=graph.identities.get(logical);assert.equal(owners?.length,1);
    assert.equal(owners[0].pointer,'');assert.notEqual(owners[0].resource,entry);
    assert(acquired.resources.some(resource=>resource.id===owners[0].resource),'The root identity owner is physically acquired');
    const reference=graph.referenceAs(entry,'/components/schemas/Model','$ref','schema');assert.equal(reference.resolution,'resolved');
    assert.equal(reference.targetResource,owners[0].resource);assert.equal(reference.targetPointer,'');
    const mappings=JSON.parse(review.manifestText).resourceMappings;
    for(const output of review.outputs)assert.equal(mappings[output.id],output.path,'Every published retrieval identity stays mapped after movement');
    const ownerOutput=review.outputs.find(output=>new URL(output.path,moved).href===owners[0].resource);assert(ownerOutput);
    assert.equal(mappings[logical],ownerOutput.path,'The declared Model identity and its physical retrieval identify the same published file');
    const manifestAvailable=new Map(review.outputs.map(output=>{const id=new URL(output.path,moved).href;return [id,{id,text:output.text,generation:0,
        aliases:Object.entries(mappings).filter(([,path])=>path===output.path).map(([uri])=>uri).sort()}];}));
    const manifestAcquired=acquirePublished(entry,manifestAvailable,mappings);
    assert.equal(analyse(manifestAcquired).status,'complete',JSON.stringify(analyse(manifestAcquired).findings));
    assert.deepEqual(await instances(manifestAcquired),[true,false,false]);
    assert.equal(createGraph(manifestAcquired).graph.identities.get(logical)?.length,1);
    // Removing the retrieval edge must not be hidden by preloading all output
    // identities or by treating a declared logical URI as a file alias.
    const broken=new Map(available),api=new SourceDocument(available.get(entry).text,entry);
    broken.set(entry,{...available.get(entry),text:api.set('/components/schemas/Model/$ref',logical+'#')});
    const incomplete=acquirePublished(entry,broken);assert.equal(analyse(incomplete).status,'incomplete');
    assert(!incomplete.resources.some(resource=>resource.id===owners[0].resource));assert.equal(input.resources[0].text,text);
});

test('a newly introduced declared-anchor dependency is acquired through the published manifest before evaluation',async()=>{
    const root='file:///identity/late-anchor/api.json',model='file:///identity/late-anchor/model.json',logical='https://schemas.invalid/delivered';
    const modelText='{"$id":"https://schemas.invalid/delivered","type":"invalid-unentered-root","$defs":{"Used":{"type":"integer","enum":[9007199254740993.00]},"Unused":{"$anchor":"spare","type":"string"}},"Example":{"value":{"exact":9007199254740993.00,"$ref":"literal-only"}}}';
    const text=JSON.stringify({openapi:'3.1.2',info:{title:'Late anchor',version:'1'},paths:{},components:{schemas:{Use:{$ref:'model.json#/$defs/Used'}},examples:{Data:{$ref:'model.json#/Example'}}}});
    const input={root,snapshot:'late-anchor',targetVersion:'3.2.1',destination:'file:///identity/late-anchor-reviewed/',resources:[{id:root,text,generation:1},{id:model,text:modelText,generation:1}]};
    const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
    const moved='file:///identity/late-anchor-moved/',entry=new URL(review.entry,moved).href,mappings=JSON.parse(review.manifestText).resourceMappings;
    const available=new Map(review.outputs.map(output=>{const id=new URL(output.path,moved).href;return [id,{id,text:output.text,generation:0}];}));
    const raw=new URL(mappings[logical],entry).href;assert.equal(available.get(raw).text,modelText);
    const original=acquirePublished(entry,available);assert.equal(analyse(original).status,'complete');assert(!original.resources.some(resource=>resource.id===raw));
    const api=new SourceDocument(available.get(entry).text,entry),changed={...available.get(entry),text:api.set('/components/schemas/Anchor',{$ref:logical+'#spare'})};
    available.set(entry,changed);
    const runtimeInstances=['"kept"','7'].map(text=>({subject:'response-body',location:'application/json',text,schema:{resource:entry,pointer:'/components/schemas/Anchor'}}));
    const stale=await evaluateSchemas({...original,resources:original.resources.map(resource=>resource.id===entry?changed:resource),runtimeInstances});
    assert.equal(stale.complete,false,'A closed capture cannot resolve a dependency added after acquisition');
    const acquired=acquirePublished(entry,available,mappings),checked=await evaluateSchemas({...acquired,runtimeInstances});
    assert.equal(checked.complete,true,JSON.stringify(checked.findings));assert.equal(checked.runtimeEvaluations.length,2);
    assert(checked.runtimeEvaluations.every(value=>value.complete));assert.deepEqual(checked.runtimeEvaluations.map(value=>value.valid),[true,false]);
    assert.equal(acquired.resources.find(resource=>resource.id===raw).text,modelText);assert(acquired.resources.every(resource=>resource.aliases===undefined));
    const graph=createGraph(acquired).graph;assert.equal(graph.identities.get(logical)?.length,1);assert.equal(graph.anchors.get(logical+'#spare')?.length,1);
    assert.deepEqual(input.resources.map(resource=>resource.text),[text,modelText]);
});

function fixture(version,target,format,self,aliases=[]){
    const root='file:///identity/contracts/api.'+format,binding={$ref:'#/components/schemas/Model'};
    const value={openapi:version,$self:self,info:{title:'Document identity',version:'business',
        description:'[Guide](guide.md#start) `./literal.md`',termsOfService:'./terms',
        contact:{url:'./contact'},license:{name:'License',url:'./license'}},
        servers:[{url:'/v1'}],externalDocs:{url:'./docs'},paths:{'/value':{post:{
            requestBody:{content:{'application/json':{schema:binding}}},
            responses:{200:{description:'Reply',content:{'application/json':{schema:binding}}}},
        }}},components:{schemas:{
            Leaf:{$id:'./schemas/leaf',type:'integer',enum:['EXACT']},
            Model:{type:'object',required:['value'],properties:{value:{$ref:'./schemas/leaf'},next:{$ref:'#/components/schemas/Model'}}},
        }},'x-literal':{$self:'data identity',$id:'data id',$ref:'data ref',number:'EXACT',empty:'',flag:false,nil:null}};
    return {root,snapshot:[version,target,format,self,...aliases].join(':'),targetVersion:target,destination:'file:///reviewed/identity/',
        resources:[{id:root,text:render(value,format),generation:1,aliases}]};
}

async function outcomes(input){
    const legacy=new SourceDocument(input.resources.find(value=>value.id===input.root).text,input.root).node('').value.swagger==='2.0';
    const samples=['{}','{"value":9007199254740993}','{"value":9007199254740992}',
        '{"value":9007199254740993,"next":{"value":9007199254740993}}','{"value":null}','false','0','"雪"'];
    const runtimeInstances=['request-body','response-body'].flatMap(subject=>samples.map(text=>({subject,text,location:'application/json',
        schema:{resource:input.root,pointer:subject==='request-body'?
            (legacy?'/paths/~1value/post/parameters/0/schema':'/paths/~1value/post/requestBody/content/application~1json/schema'):
            (legacy?'/paths/~1value/post/responses/200/schema':'/paths/~1value/post/responses/200/content/application~1json/schema')}})));
    const checked=await evaluateSchemas({...input,runtimeInstances});
    assert.equal(checked.complete,true,JSON.stringify(checked.findings));
    assert(checked.runtimeEvaluations.every(value=>value.complete));
    return checked.runtimeEvaluations.map(value=>value.valid);
}

for(const version of ['3.2.0','3.2.1'])for(const target of ['3.1.0','3.1.1','3.1.2','3.0.4','2.0'])
for(const format of ['yaml','json'])for(const self of ['', './logical/api.'+format,'https://contracts.invalid/v1/api.'+format])
test(`${version} ${format} $self=${JSON.stringify(self)} lowers to ${target} with URI and instance invariants`,async()=>{
    const input=fixture(version,target,format,self,['https://retrieval.invalid/contracts/api.'+format]);
    const before=input.resources[0].text,source=createGraph(input).graph;
    const base=source.scope(input.root,'').base,validity=await outcomes(input);
    const review=await planMigration(input);
    assert.equal(review.complete,true,JSON.stringify(review.problems));const output=review.outputs.find(value=>value.id===review.outputRoot),doc=new SourceDocument(output.text,output.id);
    assert.equal(doc.dataNode('/$self'),undefined);assert.equal(doc.node('/info/version').value,'business');
    assert.equal(doc.node('/info/contact/url').value,resolveUri('./contact',base).href);
    assert.equal(doc.node('/info/license/url').value,resolveUri('./license',base).href);
    assert.equal(doc.node('/externalDocs/url').value,resolveUri('./docs',base).href);
    assert.equal(doc.node('/info/termsOfService').value,resolveUri('./terms',base).href);
    assert(doc.node('/info/description').value.includes(resolveUri('guide.md',base).href+'#start'));
    assert(doc.node('/info/description').value.includes('`./literal.md`'));
    assert.equal(doc.dataJson('/x-literal'),new SourceDocument(before,input.root).dataJson('/x-literal'));
    if(format==='yaml')assert(output.text.startsWith('# Keep identity comments 雪\r\n'));
    const converted={root:review.outputRoot,snapshot:'identity-cold',resources:review.outputs.map(value=>({id:value.id,text:value.text,generation:0}))};
    assert.equal(analyse(converted).status,'complete');assert.deepEqual(await outcomes(converted),validity);
    const targetGraph=createGraph(converted).graph;
    if(target==='2.0'){
        assert.equal(doc.node('/host').value,'retrieval.invalid');assert.equal(doc.node('/basePath').value,'/v1');
    }else{
        assert.equal(doc.node('/servers/0/url').value,'https://retrieval.invalid/v1');
        assert.equal(documentUriBase(targetGraph,targetGraph.scope(converted.root,'/info')),review.outputRoot);
    }
    const moved='file:///moved/identity/';
    const relocated={root:new URL(review.entry,moved).href,snapshot:'identity-moved',resources:review.outputs.map(value=>({
        id:new URL(value.path,moved).href,text:value.text,generation:0}))};
    assert.equal(analyse(relocated).status,'complete');assert.deepEqual(await outcomes(relocated),validity);
    assert.equal(input.resources[0].text,before);
});

for(const format of ['yaml','json'])for(const self of ['https://contracts.invalid/dynamic',''])test(`${format} document-level dynamic anchor bindings survive $self=${JSON.stringify(self)} lowering`,async()=>{
    const root='file:///identity/dynamic/api.'+format;
    const value={openapi:'3.2.1',$self:self,info:{title:'Dynamic identity',version:'1'},paths:{},components:{schemas:{
        Tree:{$dynamicAnchor:'node',type:'object',required:['value'],properties:{value:{type:'integer'},next:{$dynamicRef:'#node'}}},
        Strict:{$id:'strict',$dynamicAnchor:'node',allOf:[{$ref:(self||root)+'#node'}],properties:{value:{minimum:2}}},
    }}};
    const text=render(value,format),input={root,snapshot:'dynamic-identity',resources:[{id:root,text,generation:1}],targetVersion:'3.1.2',destination:'file:///reviewed/dynamic-identity/'};
    async function instances(capture){
        const runtimeInstances=['Tree','Strict'].flatMap(name=>['{"value":1,"next":{"value":1}}','{"value":2,"next":{"value":1}}',
            '{"value":2,"next":{"value":2}}','{"value":false}','{}'].map(text=>({subject:'response-body',text,location:'application/json',schema:{resource:capture.root,pointer:'/components/schemas/'+name}})));
        const result=await evaluateSchemas({...capture,runtimeInstances});assert.equal(result.complete,true,JSON.stringify(result.findings));
        assert(result.runtimeEvaluations.every(value=>value.complete));return result.runtimeEvaluations.map(value=>value.valid);
    }
    const before=await instances(input),review=await planMigration(input);
    assert.equal(review.complete,true,JSON.stringify(review.problems));
    const converted={root:review.outputRoot,snapshot:'dynamic-cold',resources:review.outputs.map(value=>({id:value.id,text:value.text,generation:0}))};
    assert.deepEqual(await instances(converted),before);
    const {graph}=createGraph(converted),dynamic=graph.references.filter(value=>value.keyword==='$dynamicRef');
    if(self){
     const retained=graph.identities.get(self);
     assert.equal(retained?.length,1);assert.equal(retained[0].kind,'schema','The removed document identity belongs to one real Schema resource');
    }
    assert(dynamic.length>0);assert(dynamic.every(value=>value.resolution==='resolved'&&value.dynamic?.anchor==='node'));
    const moved='file:///moved/dynamic-identity/';
    const relocated={root:new URL(review.entry,moved).href,snapshot:'dynamic-moved',resources:review.outputs.map(value=>({id:new URL(value.path,moved).href,text:value.text,generation:0}))};
    assert.deepEqual(await instances(relocated),before);
    assert.equal(input.resources[0].text,text);
    const older=await planMigration({...input,targetVersion:'3.0.4'});
    assert.equal(older.complete,false);assert.deepEqual(older.outputs,[]);
    assert(older.problems.some(problem=>problem.pointer.includes('Tree')&&problem.code!=='migration.feature.newer'));
});

test('document identity lowering leaves literal Schema IDs with their data owner',async()=>{
 const root='file:///self-literal/api.json',value={openapi:'3.2.1',$self:'https://contracts.invalid/self-api',info:{title:'Literal identity',version:'1'},paths:{},
  components:{schemas:{Use:{$ref:'#/components/examples/Payload/value'}},examples:{Payload:{value:{$id:'model',type:'integer'}}}}};
 const text=JSON.stringify(value),input={root,snapshot:'self-literal',resources:[{id:root,generation:1,text}],targetVersion:'3.1.2',destination:'file:///self-literal-output/'};
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output={root:review.outputRoot,snapshot:'self-literal-cold',resources:review.outputs.map(value=>({id:value.id,text:value.text,generation:0}))};
 const checked=await evaluateSchemas({...output,runtimeInstances:['7','"7"'].map(text=>({subject:'response-body',location:text,text,schema:{resource:output.root,pointer:'/components/schemas/Use'}}))});
 assert.equal(checked.complete,true,JSON.stringify(checked.findings));assert.deepEqual(checked.runtimeEvaluations.map(value=>value.valid),[true,false]);
 const graph=createGraph(output).graph;
 assert.equal(graph.docs.get(output.root).dataJson('/components/examples/Payload/value'),'{"$id":"model","type":"integer"}');
 assert.equal(input.resources[0].text,text);
});

for(const format of ['yaml','json'])test(`${format} cross-document identity edges keep both defining owners`,async()=>{
    const root='file:///identity/multi/api.'+format,shared='file:///identity/multi/shared.'+format;
    const input={root,snapshot:'multi-identity',targetVersion:'3.1.2',destination:'file:///reviewed/multi-identity/',resources:[
        {id:root,generation:1,text:render({openapi:'3.2.1',$self:'https://contracts.invalid/main',info:{title:'Main',version:'1'},
            paths:{'/value':{get:{responses:{200:{$ref:'shared#/components/responses/Value'}}}}}},format)},
        {id:shared,generation:2,text:render({openapi:'3.2.1',$self:'https://contracts.invalid/shared',info:{title:'Shared',version:'1'},paths:{},
            components:{responses:{Value:{description:'Value',content:{'application/json':{schema:{$ref:'main#/components/schemas/Value'}}}}},schemas:{}}},format)},
    ]};
    const first=format==='json'?JSON.parse(input.resources[0].text):YAML.parse(input.resources[0].text);
    first.components={schemas:{Value:{type:'string',enum:['café']}}};input.resources[0].text=render(first,format);
    const originals=input.resources.map(value=>value.text),review=await planMigration(input);
    assert.equal(review.complete,true,JSON.stringify(review.problems));
    assert.equal(review.outputs.filter(output=>new SourceDocument(output.text,output.id).dataNode('/openapi')?.value==='3.1.2').length,2,'Both original OpenAPI entries retain a native root');
    const moved='file:///moved/multi-identity/',converted={root:new URL(review.entry,moved).href,snapshot:'multi-cold',resources:review.outputs.map(value=>({id:new URL(value.path,moved).href,text:value.text,generation:0}))};
    assert.equal(analyse(converted).status,'complete');
    const {graph}=createGraph(converted);assert(graph.references.every(value=>value.resolution==='resolved'));
    assert(graph.references.some(value=>value.resource!==value.targetResource));
    assert.deepEqual(input.resources.map(value=>value.text),originals);
});

test('missing resources still block document identity conversion without outputs',async()=>{
    const input=fixture('3.2.1','3.1.2','json','https://contracts.invalid/api');
    input.resources[0].text=new SourceDocument(input.resources[0].text,input.root).set('/components/schemas/Missing',{$ref:'missing.yaml'});
    const before=input.resources[0].text,review=await planMigration(input);
    assert.equal(review.complete,false);assert.deepEqual(review.outputs,[]);assert.deepEqual(review.changes,[]);
    assert(review.problems.some(problem=>problem.reason==='source-incomplete'));assert.equal(input.resources[0].text,before);
});

test('a shared YAML identity lowers while retaining other literal consumers',async()=>{
    const root='file:///identity/shared/api.yaml';
    const text='openapi: 3.2.1\r\n$self: &identity https://contracts.invalid/api\r\n'+
        'info: {title: Shared identity, version: "1"}\r\npaths: {}\r\nx-identity: *identity\r\n';
    const input={root,snapshot:'shared-identity',targetVersion:'3.1.2',destination:'file:///reviewed/shared-identity/',
        resources:[{id:root,text,generation:1}]};
    const review=await planMigration(input);
    assert.equal(review.complete,true,JSON.stringify(review.problems));
    const output=review.outputs.find(output=>output.id===review.outputRoot),doc=new SourceDocument(output.text,output.id);
    assert.equal(doc.dataNode('/$self'),undefined);assert.equal(doc.dataNode('/openapi').value,'3.1.2');
    assert.equal(doc.dataNode('/x-identity').value,'https://contracts.invalid/api');
    const checked=analyse({root:output.id,snapshot:'cold-shared-identity',resources:review.outputs.map(output=>({...output,generation:0}))});
    assert.equal(checked.status,'complete',JSON.stringify(checked.findings));
    assert(review.presentationChanges.some(change=>change.resource===root&&change.pointer==='/x-identity'));
    assert.equal(input.resources[0].text,text);
});

for(const targetVersion of ['3.1.2','3.2.1'])test(`retrieval, document and nested resource identities stay independent for ${targetVersion}`,async()=>{
 const input=require('./migration_schema_resources_fixture.cjs')('json',targetVersion),first=JSON.parse(input.resources[0].text);
 first.$self='https://documents.invalid/first/api';input.resources[0].text=JSON.stringify(first);
 input.resources[0].aliases=['https://retrieval.invalid/captured/api'];
 const before=input.resources.map(resource=>resource.text),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const output={root:review.outputRoot,snapshot:'cold-nested-identities',resources:review.outputs.map(output=>({id:output.id,text:output.text,generation:0}))};
 const graph=createGraph(output).graph,root=graph.docs.get(output.root);
 assert.equal(root.dataNode('/jsonSchemaDialect').value,'https://json-schema.org/draft/2020-12/schema');
 for(const reference of graph.entryReferences())assert.equal(reference.resolution,'resolved');
 assert(graph.entryReferences().some(reference=>reference.keyword==='$dynamicRef'&&reference.dynamic));
 const result=await evaluateSchemas({...output,runtimeInstances:['{"n":9007199254740993,"tag":"First","next":{"n":9007199254740993}}',
  '{"n":9007199254740993,"tag":"First","next":{"n":9007199254740993,"tag":"First"}}'].map(text=>({subject:'response-body',location:text,text,schema:{resource:output.root,pointer:'/components/schemas/Strict'}}))});
 assert.equal(result.complete,true,JSON.stringify(result.findings));assert.deepEqual(result.runtimeEvaluations.map(value=>value.valid),[false,true]);
 assert.deepEqual(input.resources.map(resource=>resource.text),before);
});
