const {SourceDocument} = require('./dist/document.cjs');
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {createHash} = require('node:crypto');
const YAML = require('yaml');
const {analyse,createGraph} = require('./dist/model.cjs');
const {evaluateSchemas} = require('./dist/schema_evaluation.cjs');
const {requestOperation} = require('./dist/execution.cjs');
const {planMigration} = require('./dist/migration.cjs');


const versions = ['3.0.0', '3.0.1', '3.0.2', '3.0.3', '3.0.4', '3.1.0', '3.1.1', '3.1.2', '3.2.0', '3.2.1'];
const formats = ['yaml', 'json'];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const render = (value, format) => (format === 'yaml' ? '# Keep Unicode 雪\r\n' + YAML.stringify(value).replaceAll('\n', '\r\n') : JSON.stringify(value)) + '\r\n';
for(const style of ['|+','>+'])for(const newline of ['\n','\r\n'])test(`YAML ${style} ${JSON.stringify(newline)} preserves serialized entity termination`,async()=>{
 const root='file:///block-entity/api.yaml',text=[
  'openapi: 3.2.1','info: {title: Block entity, version: "1"}','paths:','  /echo:','    post:',
  '      requestBody:','        content:','          text/event-stream:','            schema: {type: array}',
  '            examples:','              Entity: {$ref: "#/components/examples/Entity"}',
  '      responses: {"204": {description: Empty}}','components:','  examples:','    Entity:',
  '      serializedValue: '+style,'        data: first 雪','        data: second','','','      summary: Retained','x-literal: retained','',
 ].join(newline),input={root,snapshot:'block-entity',resources:[{id:root,text,generation:1}],targetVersion:'3.1.2',destination:'file:///block-entity-output/'};
 const bytes=packet=>Buffer.from(requestOperation({...packet,resource:packet.root,pointer:'/paths/~1echo/post'}).requestBody.content[0].examples[0].raw,'utf8').toString('base64');
 const expected=bytes(input),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const cold={root:review.outputRoot,snapshot:'block-entity-cold',resources:review.outputs.map(output=>({...output,generation:0}))};
 assert.equal(analyse(cold).status,'complete');assert.equal(bytes(cold),expected);
 const output=new SourceDocument(cold.resources.find(resource=>resource.id===cold.root).text,cold.root);
 assert.equal(output.dataNode('/components/examples/Entity/summary').value,'Retained');assert.equal(output.dataNode('/x-literal').value,'retained');
 assert.equal(input.resources[0].text,text);
});
for(const version of ['3.0.4','3.1.2','3.2.1'])test(`${version} pretty JSON request and response examples retain actual entity bytes in Swagger`,async()=>{
 const root='file:///pretty-entities/api.json',media={schema:{type:'object'},example:{n:9007199254740993,nested:{text:'snow 雪'}}},
  value={openapi:version,info:{title:'Pretty entities',version:'1'},servers:[{url:'https://api.invalid'}],paths:{'/echo':{post:{requestBody:{content:{'application/json':media}},responses:{200:{description:'Echo',content:{'application/json':media}}}}}}},
  text=JSON.stringify(value,null,2).replaceAll('9007199254740992','9007199254740993.00'),input={root,snapshot:'pretty-entities',resources:[{id:root,text,generation:0}],targetVersion:'2.0',destination:'file:///reviewed/pretty/'};
 const examples=packet=>{
  const operation=requestOperation({...packet,resource:packet.root,pointer:'/paths/~1echo/post'});
  return [operation.requestBody,operation.responses.find(response=>response.status==='200')].map(body=>{
   const example=body.content.find(media=>media.mediaType==='application/json').examples[0];assert(example);
   return Buffer.from(example.raw,'utf8').toString('base64');
  });
 };
 const before=examples(input),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 const cold={root:review.outputRoot,snapshot:'cold-pretty-entities',resources:review.outputs.map(output=>({id:output.id,text:output.text,generation:0}))};
 assert.equal(analyse(cold).status,'complete');assert.deepEqual(examples(cold),before);assert.equal(input.resources[0].text,text);
});
const packet = (id, bytes, aliases = []) => ({version: 1, id, generation: 3, aliases, state: 'available', identity: hash(bytes), base64: bytes.toString('base64'), byteLength: bytes.length});
for(const format of ['yaml','json'])test(`R3c-3 ${format} whole-query external bytes retain identity after multi-field projection`,async()=>{
 const input=require('./migration_b05_r3c3_fixture.cjs')('3.2.1',format),bytes=Buffer.from('count=9007199254740993.00&q=a%2Bb&flag=false');
 input.whole.content['application/x-www-form-urlencoded'].examples={Captured:{summary:'Original resource',externalValue:'./wire.bin'}};
 input.exampleResources=[packet('file:///captured/wire.bin',bytes)];input.refresh();
 const before=JSON.stringify(input),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 assert.deepEqual(review.exampleOutputs,[],'Projected native data examples have no surviving external locator to copy');
 const captured=review.affectedExampleResources.find(resource=>resource.id==='file:///captured/wire.bin');assert(captured);
 assert.equal(captured.identity,hash(bytes));assert.equal(captured.generation,3);
 const resources=review.outputs.map(output=>({...output,generation:0})),examples=review.exampleOutputs.map(output=>({...packet(output.id,Buffer.from(output.base64,'base64')),generation:0}));
 const cold={root:review.outputRoot,resources,exampleResources:examples,snapshot:'cold-query-external'};
 assert.equal((await evaluateSchemas(cold)).complete,true);const parameters=requestOperation({...cold,resource:cold.root,pointer:'/paths/~1p/get'}).parameters;
 assert.deepEqual(parameters.map(parameter=>parameter.name),['count','q','flag']);assert(parameters.every(parameter=>parameter.examples[0].name==='Captured'));
 assert.deepEqual(parameters.map(parameter=>Buffer.from(parameter.examples[0].raw,'utf8').toString('base64')),
  ['9007199254740993.00','["a+b"]','false'].map(text=>Buffer.from(text,'utf8').toString('base64')),'Projected native examples retain exact numeric lexemes and decoded field values');
 const graph=createGraph(cold).graph;
 for(const parameter of parameters){const source=parameter.examples[0].source;
  assert.equal(graph.docs.get(source.resource).dataNode(source.pointer.slice(0,source.pointer.lastIndexOf('/'))+'/summary').value,'Original resource');}
 assert.equal(JSON.stringify(input),before);
 input.exampleResources=[];const refused=await planMigration(input);assert.equal(refused.complete,false);assert.deepEqual(refused.outputs,[]);
 assert(refused.problems.some(problem=>problem.reason==='unavailable-proof'),JSON.stringify(refused.problems));
});

for(const format of formats)for(const kind of ['json','latin1','empty'])test(`B05-R2 ${format} captured ${kind} response examples materialize exact bytes through reusable chains`,async()=>{
 const f=fixture('3.0.4',format,kind);delete f.value.paths['/echo'].post.requestBody;
 const original=f.value.paths['/echo'].post.responses[200].content[f.mediaType];
 original.examples={First:{$ref:'#/components/examples/Alias'},Same:{$ref:'#/components/examples/Bytes'}};
 f.value.components={examples:{Alias:{$ref:'#/components/examples/Bytes'},Bytes:{externalValue:'./data/example.bin'}},responses:{Reply:f.value.paths['/echo'].post.responses[200]}};
 f.value.paths['/echo'].post.responses[200]={$ref:'#/components/responses/Reply'};
 f.input.resources[0].text=render(f.value,format);f.input.targetVersion='2.0';
 const before=JSON.stringify(f.input),plan=await planMigration(f.input);assert.equal(plan.complete,true,JSON.stringify(plan.problems));
 assert.deepEqual(plan.exampleOutputs,[],'The standard literal owns these bytes without a second loader or external target');
 const cold=delivered(plan),op=requestOperation({...cold,resource:cold.root,pointer:'/paths/~1echo/post'}),example=op.responses[0].content[0].examples[0];
 const bytes=kind==='latin1'?Buffer.from(example.raw,'latin1'):Buffer.from(example.raw,'utf8');assert.deepEqual(bytes,f.bytes);
 const evaluated=await evaluateSchemas(cold);assert.equal(evaluated.complete,true,JSON.stringify(evaluated.findings));
 assert.equal(JSON.stringify(f.input),before);assert.equal((await planMigration(f.input)).identity,plan.identity);
});
for(const format of formats)test(`B05-R2 ${format} JSON request and response use exact captured examples without changing independent schemas`,async()=>{
 const f=fixture('3.0.4',format),before=JSON.stringify(f.input);f.input.targetVersion='2.0';
 const plan=await planMigration(f.input);assert.equal(plan.complete,true,JSON.stringify(plan.problems));assert.deepEqual(plan.exampleOutputs,[]);
 const cold=delivered(plan),operation=requestOperation({...cold,resource:cold.root,pointer:'/paths/~1echo/post'});
 for(const media of [operation.requestBody.content[0],operation.responses[0].content[0]])assert.equal(media.examples[0].raw,f.bytes.toString('utf8'));
 assert.equal(JSON.stringify({...f.input,targetVersion:JSON.parse(before).targetVersion}),before);
});
for(const format of formats)test(`B05-R2 ${format} distinct captured JSON/text bytes share one proved data example`,async()=>{
 const root='file:///approved/mixed.'+format,jsonId='file:///approved/json.bin',textId='file:///approved/text.bin',text='café 雪';
 const content={'application/json':{schema:{type:'string'},examples:{Wire:{externalValue:'json.bin'}}},
  'text/plain; charset=utf-8':{schema:{type:'string'},examples:{Wire:{externalValue:'text.bin'}}}};
 const value={openapi:'3.0.4',info:{title:'Media bytes',version:'1'},servers:[{url:'https://api.invalid'}],paths:{'/echo':{post:{requestBody:{content},responses:{204:{description:'Empty'}}}}}};
 const input={root,resources:[{id:root,text:render(value,format),generation:0}],exampleResources:[packet(jsonId,Buffer.from(JSON.stringify(text))),packet(textId,Buffer.from(text))],snapshot:'mixed-wire-bytes',targetVersion:'2.0',destination:'file:///review/mixed-wire/'};
 const plan=await planMigration(input);assert.equal(plan.complete,true,JSON.stringify(plan.problems));assert.deepEqual(plan.exampleOutputs,[]);
 const cold=delivered(plan),body=requestOperation({...cold,resource:cold.root,pointer:'/paths/~1echo/post'}).requestBody;
 assert.deepEqual(body.content.map(media=>[media.mediaType,media.examples[0].raw]),[['application/json',JSON.stringify(text)],['text/plain; charset=utf-8',text]]);
});
for(const format of formats)test(`B05-R2 ${format} captured JSON whitespace and unavailable captures cannot silently change bytes`,async()=>{
 const f=fixture('3.0.4',format);f.input.targetVersion='2.0';f.input.exampleResources=[packet(f.id,Buffer.from('  {"n":9007199254740993.00}\r\n'))];
 const plan=await planMigration(f.input);assert.equal(plan.complete,false);assert.deepEqual(plan.outputs,[]);assert.deepEqual(plan.exampleOutputs,[]);
 assert(plan.problems.some(p=>p.code==='migration.example.wire-bytes'&&p.reason==='target-representation'),JSON.stringify(plan.problems));
 const missing=await planMigration({...f.input,exampleResources:[]});assert.equal(missing.complete,false);assert(missing.problems.some(p=>p.code.startsWith('migration.validation.')));
});

for(const format of formats)test(`${format} migration publishes examples and schemas used only by a connected secondary entry`,async()=>{
 const root='file:///approved/a.'+format,other='file:///approved/b.'+format,model='file:///approved/model.'+format,id='file:///approved/b.bin';
 const media={schema:{$ref:'model.'+format+'#/Node'},examples:{Wire:{externalValue:'b.bin'}}};
 const first={openapi:'3.1.2',info:{title:'Primary',version:'business'},paths:{},components:{examples:{Entry:{$ref:'b.'+format+'#/components/examples/Entry'}}}};
 const second={openapi:'3.1.2',info:{title:'Secondary',version:'business'},paths:{'/echo':{post:{requestBody:{required:true,content:{'application/json':media}},responses:{200:{description:'Reply',content:{'application/json':media}}}}}},
  components:{examples:{Entry:{value:{$ref:'literal-only.json',flag:false}}}}};
 const bytes=Buffer.from('9007199254740993.00'),input={root,snapshot:'secondary-entry-bytes',targetVersion:'3.2.1',destination:'file:///published/entries/',
  resources:[{id:root,text:render(first,format),generation:1},{id:other,text:render(second,format),generation:2},
   {id:model,text:format==='yaml'?'Node: {type: integer, enum: [9007199254740993.00]}\r\n':'{"Node":{"type":"integer","enum":[9007199254740993.00]}}',generation:3}],exampleResources:[packet(id,bytes)]};
 const originals=input.resources.map(resource=>resource.text),review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 assert.equal(review.exampleOutputs.length,1);assert.deepEqual(Buffer.from(review.exampleOutputs[0].base64,'base64'),bytes);
 assert.equal(review.exampleOutputs[0].occurrences.length,2);assert(review.exampleOutputs[0].occurrences.every(value=>value.source.resource===other));
 const destination='file:///moved/secondary/',cold=delivered(review,destination),secondary=review.outputs.find(output=>output.id===review.changes.find(change=>change.resource===other).destination);
 const rootB=new URL(secondary.path,destination).href,packetB={...cold,root:rootB};
 for(const root of [cold.root,rootB])assert.equal(analyse({...cold,root}).status,'complete',JSON.stringify(analyse({...cold,root}).findings));
 const evaluated=await evaluateSchemas(packetB);assert.equal(evaluated.complete,true,JSON.stringify(evaluated.findings));
 assert.equal(evaluated.serializedEvaluations.length,2);assert(evaluated.serializedEvaluations.every(value=>value.complete&&value.valid&&value.external.identity===hash(bytes)));
 const request=requestOperation({...packetB,resource:rootB,pointer:'/paths/~1echo/post'});
 assert.equal(request.requestBody.content[0].examples[0].wireBase64,bytes.toString('base64'));
 assert.deepEqual(input.resources.map(resource=>resource.text),originals);
});

function fixture(version, format, kind = 'json') {
  const root = 'file:///approved/api.' + format, id = 'file:///approved/data/example.bin';
  const mediaType = {json: 'application/json', latin1: 'text/plain; charset=iso-8859-1', empty: 'text/plain', mime: 'multipart/form-data; boundary=Test'}[kind];
  const bytes = kind === 'json' ? Buffer.from('{"n":9007199254740993.00,"empty":"","null":null,"false":false,"zero":0,"unicode":"雪😀","$ref":"payload-only"}') :
    kind === 'empty' ? Buffer.alloc(0) : kind === 'latin1' ? Buffer.from([99, 97, 102, 233]) :
      Buffer.from('--Test\r\nContent-Disposition: form-data; name="label"\r\nContent-Type: text/plain; charset=iso-8859-1\r\n\r\ncafé\r\n--Test--\r\n', 'latin1');
  const schema = kind === 'json' ? {type: 'object', required: ['n'], properties: {n: {type: 'integer', minimum: 9007199254740992}}} :
    kind === 'mime' ? {type: 'object', required: ['label'], properties: {label: {type: 'string', enum: ['café']}}} :
      {type: 'string', enum: [kind === 'empty' ? '' : 'café']};
  const media = {schema, examples: {Local: {externalValue: './data/example.bin'}}};
  const value = {openapi: version, info: {title: 'Original', version: 'business'}, servers: [{url: 'https://api.invalid'}],
    paths: {'/echo': {post: {requestBody: {required: true, content: {[mediaType]: media}}, responses: {200: {description: 'Reply', content: {[mediaType]: media}}}}}},
    'x-literal': {externalValue: 'data-only', $ref: 'data-only.json', n: 0, nil: null, flag: false}};
  const input = {root, snapshot: 'same-caller-tag', resources: [{id: root, generation: 2, text: render(value, format)}],
    exampleResources: [packet(id, bytes)], targetVersion: version.startsWith('3.2') ? '3.0.4' : version.startsWith('3.1') ? '3.2.1' : '3.1.2', destination: 'file:///separate/review/'};
  return {input, value, id, bytes, mediaType, schema};
}

function delivered(plan, destination = 'file:///separate/moved%20%E9%9B%AA/') {
  const aliases = path => Object.entries(JSON.parse(plan.manifestText).resourceMappings).filter(([, mapped]) => mapped === path).map(([uri]) => uri).sort();
  const resources = plan.outputs.map(output => ({id: new URL(output.path, destination).href, text: output.text, generation: 0, aliases: aliases(output.path)}));
  const exampleResources = plan.exampleOutputs.map(output => ({...packet(new URL(output.path, destination).href, Buffer.from(output.base64, 'base64'), aliases(output.path)), generation: 0}));
  return {root: new URL(plan.entry, destination).href, snapshot: 'cold-output', resources, exampleResources};
}

async function assertPortable(f, input = f.input) {
  const original = JSON.stringify(input);
  const plan = await planMigration(input);
  assert.equal(plan.complete, true, JSON.stringify(plan.problems));
  assert.equal(plan.exampleOutputs.length, 1);
  const copy = plan.exampleOutputs[0];
  if(input.resources[0].id.endsWith('.yaml'))assert(plan.outputs.find(value => value.id === plan.outputRoot).text.includes('# Keep Unicode 雪'));
  assert.equal(copy.identity, hash(f.bytes));
  assert.equal(copy.byteLength, f.bytes.length);
  assert.deepEqual(Buffer.from(copy.base64, 'base64'), f.bytes);
  assert.equal(copy.source.resource, f.id);
  assert.equal(copy.source.generation, 3);
  assert(copy.occurrences.length >= 1);
  assert(copy.occurrences.every(occurrence => occurrence.source.resource.startsWith('file:///approved/') && occurrence.source.pointer.endsWith('/externalValue')));
  assert(JSON.parse(plan.manifestText).resourceMappings && Object.values(JSON.parse(plan.manifestText).resourceMappings).includes(copy.path));
  assert.equal(new URL(copy.path,f.input.destination).href,copy.id);
  const reopened = delivered(plan);
  assert(reopened.resources.every(value => !value.aliases.some(alias => alias.startsWith('file:///approved/'))));
  const analysis = analyse(reopened);
  assert.equal(analysis.complete, true, JSON.stringify(analysis.findings));
  const checked = await evaluateSchemas(reopened);
  assert.equal(checked.complete, true, JSON.stringify(checked.findings));
  assert(checked.serializedEvaluations.length >= 2);
  assert(checked.serializedEvaluations.every(value => value.complete && value.valid), JSON.stringify(checked.findings));
  assert(checked.serializedEvaluations.every(value => value.external.identity === hash(f.bytes)));
  assert(!analysis.references.some(value => value.value === 'payload-only' || value.value === 'data-only.json'));
  const operation = requestOperation({...reopened, resource: reopened.root, pointer: '/paths/~1echo/post'});
  if(!f.mediaType.startsWith('multipart/')) {
    const selected = operation.requestBody.content.find(value => value.mediaType === f.mediaType).examples[0];
    assert.equal(selected.wireBase64, f.bytes.toString('base64'));
  }
  assert.deepEqual(YAML.parse(plan.outputs.find(value => value.id === plan.outputRoot).text)['x-literal'], f.value['x-literal']);
  assert.equal(JSON.stringify(input), original);
  const repeat = await planMigration(input);
  assert.equal(repeat.identity, plan.identity);
  assert.deepEqual(repeat.exampleOutputs, plan.exampleOutputs);
  return plan;
}

for(const version of versions) for(const format of formats) for(const kind of ['json', 'latin1', 'mime', 'empty']) {
  test(`${version} ${format} ${kind} migration publishes exact examples and cold reopens after relocation`, async () => {
    await assertPortable(fixture(version, format, kind));
  });
}
for(const targetVersion of versions) for(const format of formats) test(`${format} available example copy uses target ${targetVersion} rules`, async () => {
  const f = fixture('3.0.4', format);
  await assertPortable(f, {...f.input, targetVersion});
});
for(const format of formats) for(const logical of [false, true]) test(`${format} referenced Example defining base ${logical ? 'with $self' : 'with retrieval aliases'} survives changed output base`, async () => {
  const f = fixture(logical ? '3.2.1' : '3.1.2', format, 'latin1');
  f.input.targetVersion = '3.2.1';
  if(logical) f.value.$self = 'https://contracts.invalid/api.' + format;
  const fragment = 'file:///approved/definitions/examples.' + format;
  const alias = 'https://contracts.invalid/definitions/examples.' + format;
  const example = {externalValue: '../data/example.bin'};
  for(const media of [f.value.paths['/echo'].post.requestBody.content[f.mediaType], f.value.paths['/echo'].post.responses[200].content[f.mediaType]])
    media.examples = {Local: {$ref: './definitions/examples.' + format + '#/Example'}};
  f.input.resources = [{...f.input.resources[0], text: render(f.value, format)}, {id: fragment, text: render({Example: example}, format), generation: 0, aliases: [alias]}];
  f.input.exampleResources = [packet(f.id, f.bytes, ['https://contracts.invalid/data/example.bin'])];
  const plan = await assertPortable(f);
  assert(plan.exampleOutputs[0].occurrences.every(value => value.source.resource === fragment));
});
for(const format of formats) for(const condition of ['invalid', 'missing', 'denied', 'unsupported']) test(`${format} ${condition} example prevents every migration output`, async () => {
  const f = fixture('3.0.4', format);
  if(condition === 'invalid') f.input.exampleResources = [packet(f.id, Buffer.from('{"n":0}'))];
  if(condition === 'missing') f.input.exampleResources = [];
  if(condition === 'denied') f.input.exampleResources = [{version: 1, id: f.id, aliases: [], generation: 0, identity: hash(Buffer.from('denied')), state: 'unavailable', problem: {code: 'example.external-value.denied', message: 'Controlled denial', condition: 'unavailable'}}];
  if(condition === 'unsupported') {
    f.value.paths['/echo'].post.requestBody.content = {'application/xml': {schema: f.schema, examples: {Local: {externalValue: './data/example.bin'}}}};
    f.input.resources[0].text = render(f.value, format);
  }
  const before = JSON.stringify(f.input), plan = await planMigration(f.input);
  assert.equal(plan.complete, false);
  assert.deepEqual(plan.outputs, []);assert.deepEqual(plan.exampleOutputs, []);
  assert(plan.problems.some(value => value.code.startsWith('migration.validation.')));
  assert.equal(JSON.stringify(f.input), before);
});
for(const format of formats) test(`${format} byte identity changes invalidate a review even with a repeated caller snapshot tag`, async () => {
  const f = fixture('3.0.4', format);
  const first = await planMigration(f.input);
  const second = await planMigration({...f.input, exampleResources: [packet(f.id, Buffer.from('{"n":9007199254740994.00}'))]});
  assert.equal(first.complete, true);assert.equal(second.complete, true, JSON.stringify(second.problems));
  assert.notEqual(first.identity, second.identity);
  assert.notEqual(first.exampleOutputs[0].identity, second.exampleOutputs[0].identity);
});
for(const format of formats) test(`${format} inline and Swagger examples do not acquire or copy payload-looking keys`, async () => {
  const root = 'file:///approved/swagger.' + format;
  const payload = {externalValue: './data-only.bin', $ref: 'literal', empty: '', nil: null, flag: false, zero: 0};
  const value = {swagger: '2.0', info: {title: 'Payload', version: '1'}, host: 'api.invalid', schemes: ['https'], produces: ['application/json'], paths: {'/': {get: {responses: {200: {description: 'Reply', schema: {type: 'object'}, examples: {'application/json': payload}}}}}}};
  const plan = await planMigration({root, snapshot: 'swagger-control', resources: [{id: root, text: render(value, format), generation: 0}], targetVersion: '3.2.1', destination: 'file:///separate/review/'});
  assert.equal(plan.complete, true, JSON.stringify(plan.problems));assert.deepEqual(plan.exampleOutputs, []);
  const checked = await evaluateSchemas(delivered(plan));
  assert.equal(checked.complete, true, JSON.stringify(checked.findings));
});
for(const format of formats) {
  test(`${format} mixed-version roots share one approved byte copy and reopen each occurrence`, async () => {
    const f = fixture('3.0.4', format), secondary = 'file:///approved/secondary.' + format;
    const other = {...f.value, openapi: '3.2.1', info: {title: 'Secondary', version: 'business'}};
    f.input.resources.push({id: secondary, text: render(other, format), generation: 0});
    f.input.targetVersion = '3.2.1';
    const plan = await assertPortable(f), reopened = delivered(plan);
    assert.equal(plan.exampleOutputs[0].occurrences.length, 4);
    for(const entry of JSON.parse(plan.manifestText).roots) {
      const result = await evaluateSchemas({...reopened, root: new URL(entry.path, 'file:///separate/moved%20%E9%9B%AA/').href});
      assert.equal(result.complete, true, JSON.stringify(result.findings));
      assert(result.serializedEvaluations.every(value => value.complete && value.valid));
    }
  });
  test(`${format} unused captured bytes are owned inputs but never become output files`, async () => {
    const f = fixture('3.0.4', format);
    f.input.exampleResources.push(packet('file:///approved/unused.bin', Buffer.from('Keep unused')));
    const plan = await assertPortable(f);
    assert.equal(plan.affectedExampleResources.length, 2);
    assert.equal(plan.exampleOutputs.length, 1);
  });
  test(`${format} separate byte owners with equal contents retain separate copied provenance`, async () => {
    const f = fixture('3.0.4', format), other = 'file:///approved/data/other.bin';
    f.value.paths['/echo'].post.responses[200].content[f.mediaType] = {
      schema: f.schema, examples: {Other: {externalValue: './data/other.bin'}},
    };
    // The fixture shares one in-memory media value; replace just the response
    // occurrence before rendering, as two authored owners are distinct.
    f.value.paths['/echo'].post.requestBody.content = {[f.mediaType]: {
      schema: f.schema, examples: {Local: {externalValue: './data/example.bin'}},
    }};
    f.input.resources[0].text = render(f.value, format);
    f.input.exampleResources.push(packet(other, f.bytes));
    const plan = await planMigration(f.input);
    assert.equal(plan.complete, true, JSON.stringify(plan.problems));assert.equal(plan.exampleOutputs.length, 2);
    assert.deepEqual(plan.exampleOutputs.map(value => value.source.resource).sort(), [f.id, other].sort());
    assert.equal(new Set(plan.exampleOutputs.map(value => value.path)).size, 2);
    const checked = await evaluateSchemas(delivered(plan));
    assert.equal(checked.complete, true, JSON.stringify(checked.findings));
    assert(checked.serializedEvaluations.every(value => value.complete && value.valid));
  });
  test(`${format} lowering a 3.2 document identity preserves external example bytes and defining bases`, async () => {
    const f = fixture('3.2.1', format, 'latin1');
    f.value.$self = 'https://contracts.invalid/api.' + format;
    f.input.resources[0].text = render(f.value, format);
    f.input.exampleResources[0].aliases = ['https://contracts.invalid/data/example.bin'];
    const original = JSON.stringify(f.input), plan = await planMigration(f.input);
    assert.equal(plan.complete, true, JSON.stringify(plan.problems));
    assert.equal(new SourceDocument(plan.outputs.find(value => value.id === plan.outputRoot).text, plan.outputRoot).dataNode('/$self'), undefined);
    await assertPortable(f);
    assert.equal(JSON.stringify(f.input), original);
  });
}

for(const format of formats)test(`${format} shared Example and Schema roles retain entry-owned locators, descriptions and occurrence media`,async()=>{
 const root=`file:///approved/a.${format}`,other=`file:///approved/b.${format}`,fragment=`file:///approved/definitions/shared.${format}`,id='file:///approved/definitions/payload.bin';
 const reference=`definitions/shared.${format}#/Example`,bytes=Buffer.from('0');
 const api=(version,title,mediaType,schema)=>{
  const media={schema,examples:{Wire:{$ref:reference}}};
  return {openapi:version,info:{title,version:'1'},servers:[{url:'https://api.invalid'}],paths:{'/echo':{post:{
   requestBody:{required:true,content:{[mediaType]:structuredClone(media)}},responses:{200:{description:'Reply',content:{[mediaType]:structuredClone(media)}}}
  }}},components:{examples:{}}};
 };
 const first=api('3.1.2','First','application/json',{type:'integer',enum:[0]}),second=api('3.2.1','Second','text/plain',{type:'string',enum:['0']});
 first.components.examples.Bridge={$ref:`b.${format}#/components/examples/Bridge`};second.components.examples.Bridge={value:'bridge'};
 first.components.schemas={Data:{$ref:reference}};
 const example={externalValue:'./payload.bin',description:'[Guide](./example-help.md)'};
 first['x-history']=structuredClone(example);second['x-history']=structuredClone(example);
 const input={root,snapshot:'scoped-example-'+format,targetVersion:'3.2.1',destination:'file:///separate/review/',exampleResources:[packet(id,bytes)],resources:[
  {id:root,text:render(first,format),generation:1},{id:other,text:render(second,format),generation:2},
  {id:fragment,text:render({Example:example},format),generation:3},
 ]},before=JSON.stringify(input);
 for(const entry of [root,other]){
  const result=await evaluateSchemas({...input,root:entry});assert.equal(result.complete,true,JSON.stringify(result.findings));
  assert(result.serializedEvaluations.every(value=>value.complete&&value.valid));
 }
 const review=await planMigration(input);assert.equal(review.complete,true,JSON.stringify(review.problems));
 assert.equal(review.exampleOutputs.length,1);assert.equal(review.exampleOutputs[0].identity,hash(bytes));
 const cold=delivered(review);
 for(const entry of JSON.parse(review.manifestText).roots){
  const namespace=new URL(entry.path,'file:///separate/moved%20%E9%9B%AA/').href,graph=createGraph({...cold,root:namespace}).graph;
  const result=await evaluateSchemas({...cold,root:namespace});assert.equal(result.complete,true,JSON.stringify(result.findings));
  assert(result.serializedEvaluations.every(value=>value.complete&&value.valid&&value.external.identity===hash(bytes)));
  const request=requestOperation({...cold,root:namespace,resource:namespace,pointer:'/paths/~1echo/post'});
  const media=request.requestBody.content[0];assert.equal(media.examples[0].wireBase64,bytes.toString('base64'));
  const data=graph.docs.get(namespace).root.value;
  assert.deepEqual(Object.entries(data['x-history']),Object.entries(example));
  if(data.info.title==='First'){
   assert.equal(media.mediaType,'application/json');const ref=graph.referenceAs(namespace,'/components/schemas/Data','$ref','schema');
   const retained=graph.docs.get(ref.targetResource).dataNode(ref.targetPointer).value;
   assert.equal(retained.externalValue,'./payload.bin');assert(retained.description.includes('file:///approved/definitions/example-help.md'));
  }else assert.equal(media.mediaType,'text/plain');
 }
 assert.equal(JSON.stringify(input),before);
});
test('example routes retain the established 256-mapping publication bound', async () => {
  const f = fixture('3.0.4', 'json', 'empty'), examples = {};
  f.input.exampleResources = [];
  for(let index = 0; index < 257; index++) {
    const path = './data/payload-' + index + '.bin';
    examples['E' + index] = {externalValue: path};
    f.input.exampleResources.push(packet(new URL(path, f.input.root).href, Buffer.alloc(0)));
  }
  for(const media of [f.value.paths['/echo'].post.requestBody.content[f.mediaType], f.value.paths['/echo'].post.responses[200].content[f.mediaType]]) media.examples = examples;
  f.input.resources[0].text = render(f.value, 'json');
  const plan = await planMigration(f.input);
  assert.equal(plan.complete, false);assert.deepEqual(plan.outputs, []);assert.deepEqual(plan.exampleOutputs, []);
  assert(plan.problems.some(value => value.code === 'limit.migration.mappings'), JSON.stringify(plan.problems));
});
for(const format of ['yaml','json'])for(const libraryFragment of [false,true])
test(`R3b ${format} ${libraryFragment?'fragment media retain approved external example bytes through Swagger ownership':'approved external bytes cannot activate a complete library for Swagger'}`,async()=>{
 const fixture=require('./migration_b05_r3b_fixture.cjs'),{input}=fixture.capture(format,'3.2.1',{external:true,libraryFragment}),before=JSON.stringify(input);
 const result=await planMigration(input);
 if(!libraryFragment){fixture.assertCatalogueRefusal(result,input,before);return;}
 assert.equal(result.complete,true,JSON.stringify(result.problems));assert.deepEqual(result.exampleOutputs,[]);fixture.assertFragmentBytes(result,input);
 const cold=fixture.reopened(result),graph=createGraph(cold).graph;assert.equal(analyse(cold).complete,true,JSON.stringify(analyse(cold).findings));
 for(const operation of graph.operations()){
  const plan=requestOperation({...cold,resource:operation.source.resource,pointer:operation.source.pointer,occurrence:operation.occurrence});
  for(const media of [plan.requestBody.content[0],plan.responses[0].content[0]])
   assert.deepEqual(Buffer.from(media.examples[0].raw),Buffer.from(input.exampleResources[0].base64,'base64'));
 }
 assert.equal(JSON.stringify(input),before);
 const padded=Buffer.from(' 9007199254740993.00');
 for(const exampleResources of [[],input.exampleResources.map(value=>({...value,base64:padded.toString('base64'),
  byteLength:padded.length,identity:hash(padded)}))]){
  const refused=await planMigration({...input,exampleResources});assert.equal(refused.complete,false);assert.deepEqual(refused.outputs,[]);assert.deepEqual(refused.exampleOutputs,[]);
  assert(refused.problems.some(problem=>exampleResources.length?problem.code==='migration.example.wire-bytes'&&problem.reason==='target-representation':
   problem.code.startsWith('migration.validation.')),JSON.stringify(refused.problems));
 }
});
