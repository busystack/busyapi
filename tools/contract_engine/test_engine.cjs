const assert = require('node:assert/strict');
const { SourceDocument } = require('./dist/document.cjs');
const { analyse, acquireSources, propose, createGraph } = require('./dist/model.cjs');
const { planOperationMove } = require('./dist/refactoring_copy.cjs');
const resource = (text, format = 'yaml') => ({ id: 'file:///tmp/contract.' + format, text, generation: 1, identity: 'x' });
const apply = (r, actions, target = '/info') => {
    const n = new SourceDocument(r.text, r.id, true).node(target);
    const proposal = propose({ root: r.id, snapshot: 's', resources: [r], target: { resource: r.id, generation: 1, pointer: target, range: n.range, expected: r.text.slice(...n.range) }, actions });
    let text = r.text;
    for (const e of proposal.edits)
        text = text.slice(0, e.start) + e.replacement + text.slice(e.end);
    return text;
};
const move = (r, options, pointer) => {
    const plan = planOperationMove({root:r.id,snapshot:'move',resources:[r],
        contexts:[{root:r.id,resources:[r.id]}],target:{resource:r.id,generation:r.generation,pointer},
        additional:false,context:'preserve',...options});
    let text = r.text;
    for (const edit of plan.edits.filter(edit=>edit.buffer===r.id).sort((a,b)=>b.start-a.start)) {
        assert.equal(text.slice(edit.start,edit.end),edit.expected);
        text = text.slice(0,edit.start)+edit.replacement+text.slice(edit.end);
    }
    return text;
};
let tests = 0;
function test(name, fn) {
    try {
        fn();
        tests++;
        console.log('PASS ' + name);
    }
    catch (e) {
        console.error('FAIL ' + name, e);
        process.exitCode = 1;
    }
}
test('derived text with inherited metadata never reuses the old syntax', () => {
    const captured = resource('openapi: 3.2.1\ninfo: {title: Original, version: "1"}\npaths: {}\n');
    const first = createGraph({root: captured.id, resources: [captured]});
    const derived = {...captured, text: captured.text.replace('Original', 'Derived')};
    const second = createGraph({root: derived.id, resources: [derived]});
    assert.equal(second.docs.get(derived.id).node('/info/title').value, 'Derived');
    assert.equal(first.docs.get(captured.id).node('/info/title').value, 'Original');
    const other = {...derived, id: 'file:///tmp/another.yaml'};
    const third = createGraph({root: other.id, resources: [other]});
    assert.equal(third.docs.get(other.id).id, other.id);
});
for (const version of ['3.1.2', '3.2.1'])
    for (const format of ['yaml', 'json'])
        test('authoring ' + version + ' ' + format, () => {
            let r = resource(format === 'json' ? JSON.stringify({ openapi: version, info: { title: 'API', version: '1' }, paths: {} }) : `openapi: ${version}\ninfo:\n  title: 'API' # keep\n  version: "1"\npaths: {}\n`, format);
            r.text = apply(r, [{ kind: 'set', pointer: '/info/title', value: 'Edited' }]);
            if (format === 'yaml')
                assert(r.text.includes("title: 'Edited' # keep"));
            const op = '/paths/~1things/get';
            r.text = apply(r, [{ kind: 'set', pointer: op, value: {} }]);
            r.text = apply(r, [{ kind: 'set', pointer: op + '/summary', value: 'Find things' }, { kind: 'set', pointer: op + '/parameters', value: [{ name: 'q', in: 'query', required: false, schema: { type: 'string' } }] }, { kind: 'set', pointer: op + '/responses/200', value: { description: 'OK', content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }, example: { name: '😀', '$ref': 'literal' } } } } }], op);
            const result = analyse({ root: r.id, snapshot: 's', resources: [r] });
            assert.equal(result.status, 'complete');
            assert.equal(result.operations.length, 1);
            assert.equal(result.references.length, 0);
            r.text = apply(r, [{ kind: 'remove', pointer: op + '/parameters/0' }], op);
            assert.equal(new SourceDocument(r.text, r.id).node(op + '/parameters').value.length, 0);
        });
test('third identical occurrence and UTF16 ranges', () => {
 const r=resource('openapi: 3.2.1\ninfo: {title: "😀", version: "1"}\npaths:\n  /a:\n    get: {summary: same}\n  /b:\n    get: {summary: same}\n  /c:\n    query: {summary: same}\n'),original=r.text,pointer='/paths/~1c/query/summary';
 const before=new SourceDocument(original,r.id).node(pointer);
 r.text=apply(r,[{kind:'set',pointer,value:'third'}],'/paths/~1c/query');
 const after=new SourceDocument(r.text,r.id).node(pointer);
 assert.equal(after.value,'third');
 assert.equal(r.text.slice(0,after.range[0]),original.slice(0,before.range[0]));
 assert.equal(r.text.slice(after.range[1]),original.slice(before.range[1]));
});
test('strict duplicates and trailing comma', () => {
    for (const text of ['{"a":1,"a":2}', '{"a":1,}', '// no\n{}'])
        assert.throws(() => new SourceDocument(text, 'x.json'));
    assert.throws(() => new SourceDocument('a: 1\na: 2\n', 'x.yaml'));
});
test('BOM excluded and mixed line endings preserved', () => { let r = resource('openapi: 3.1.2\r\ninfo:\n  title: "A" # c\r\n  version: "1"\npaths: {}'); const old = r.text; r.text = apply(r, [{ kind: 'set', pointer: '/info/title', value: 'B' }]); assert.equal(r.text, old.replace('"A"', '"B"')); });
test('block scalar comments extensions and numeric lexemes', () => { let r = resource('openapi: 3.1.2\ninfo:\n  title: A\n  version: "1"\n  description: |\n    hello\n    world\nx-count: 1.00\npaths: {}\n'); const old = r.text; r.text = apply(r, [{ kind: 'set', pointer: '/info/title', value: 'B' }]); assert.equal(r.text, old.replace('title: A', 'title: B')); });
test('flow maps insert remove comma boundaries', () => {
    for (const format of ['json', 'yaml']) {
        let d = new SourceDocument(format === 'json' ? ' {"a":1,"b":2,"c":3} ' : ' {a: 1, b: 2, c: 3} ', 'x.' + format);
        for (const key of ['a', 'b', 'c']) {
            const removed = new SourceDocument(d.remove('/' + key), 'x.' + format);
            assert.equal(removed.root.children.size, 2);
        }
        d = new SourceDocument(d.set('/d', 'four'), 'x.' + format);
        assert.equal(d.node('/d').value, 'four');
    }
});
test('block insertion/removal adjacent comments', () => { let d = new SourceDocument('a: 1 # first\nb: 2 # second\n', 'x.yaml'); d = new SourceDocument(d.set('/c', { type: 'string' }), 'x.yaml'); assert.equal(d.node('/c/type').value, 'string'); assert(d.text.includes('a: 1 # first\nb: 2 # second\n')); const removed = new SourceDocument(d.remove('/b'), 'x.yaml'); assert.equal(removed.node('/a').value, 1); assert.equal(removed.node('/c/type').value, 'string'); });
test('local escaped pointer recursion, payload ref stays data', () => { let r = resource('openapi: 3.2.1\ninfo: {title: API, version: "1"}\npaths: {}\ncomponents:\n  schemas:\n    X: {$ref: "schema.yaml#/a~1b"}\n'); const fragment = { id: 'file:///tmp/schema.yaml', text: 'a/b: {type: object, properties: {self: {$ref: "#/a~1b"}}}', generation: 1, identity: 'f' }; const result = analyse({ root: r.id, snapshot: 's', resources: [r, fragment] }); assert.equal(result.status, 'complete'); assert.equal(result.references.length, 2); });
test('version aware additionalOperations', () => { const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths:\n  /a:\n    query: {}\n    additionalOperations:\n      COPY: {}\n'); const result = analyse({ root: r.id, snapshot: 's', resources: [r] }); assert.deepEqual(result.operations.map(o => o.method), ['query', 'COPY']); });
test('alias visual mutation is refused', () => { const r = resource('info: &x {title: A, version: "1"}\nother: *x\n'); assert.throws(() => apply(r, [{ kind: 'set', pointer: '/info/title', value: 'B' }])); });
test('stale generation and expected text', () => { const r = resource('info: {title: A}'); assert.throws(() => propose({ resources: [r], target: { resource: r.id, generation: 0, pointer: '/info' }, actions: [] })); });
test('block operation move preserves sibling and extension bytes', () => { const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths:\n  /old:\n    get:\n      summary: "same" # authored\n      x-number: 1.00\n    post: {summary: sibling}\n'); const text = move(r, {method:'put',path:'/new'}, '/paths/~1old/get'); const d = new SourceDocument(text, r.id); assert.equal(d.node('/paths/~1old/post/summary').value, 'sibling'); assert.equal(d.node('/paths/~1new/put/summary').value, 'same'); assert(text.includes('x-number: 1.00')); assert(text.includes('# authored')); });
test('block description replacement preserves following key and style', () => { let r = resource('openapi: 3.2.1\ninfo:\n  title: A\n  description: |\n    old words\n  version: "1"\npaths: {}\n'); r.text = apply(r, [{ kind: 'set', pointer: '/info/description', value: 'new words\n' }]); const d = new SourceDocument(r.text, r.id); assert.equal(d.node('/info/version').value, '1'); assert.equal(d.node('/info/description').value, 'new words\n'); assert(r.text.includes('description: |')); });
test('renaming key preserves response schema lexemes and property siblings', () => { let r = resource('info: {}\nresponses:\n  "200":\n    description: OK # unchanged\n    x-number: 1.00\n'); const text = apply(r, [{ kind: 'rename', pointer: '/responses/200', name: '201' }]); assert.equal(text, r.text.replace('"200"', '"201"')); });
test('new YAML flow operation changes path without reserializing fields', () => { let r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {}\n'); r.text = apply(r, [{ kind: 'set', pointer: '/paths/~1old/get', value: { summary: 'Before', responses: { 200: { description: 'OK' } } } }]); r.text = move(r, {method:'put',path:'/new'}, '/paths/~1old/get'); const d = new SourceDocument(r.text, r.id); assert.equal(d.node('/paths/~1new/put/summary').value, 'Before'); });
test('non-BMP scalar changes use whole UTF16 pairs', () => { const r = resource('info: {title: "😀"}'); const n = new SourceDocument(r.text, r.id).node('/info'); const p = propose({ root: r.id, snapshot: 's', resources: [r], target: { resource: r.id, generation: 1, pointer: '/info', range: n.range }, actions: [{ kind: 'set', pointer: '/info/title', value: '🠀' }] }); const e = p.edits[0]; assert.equal(e.expected, '😀'); assert.equal(e.replacement, '🠀'); });
test('referenced Path Item operations retain physical ownership', () => { const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {/things: {$ref: "paths.yaml#/Things"}}'); const fragment = { id: 'file:///tmp/paths.yaml', text: 'Things: {query: {summary: QUERY, responses: {200: {description: OK}}}}', generation: 4, identity: 'f' }; const result = analyse({ root: r.id, snapshot: 's', resources: [r, fragment] }); assert.equal(result.status, 'complete'); assert.equal(result.operations[0].resource, fragment.id); assert.equal(result.operations[0].pointer, '/Things/query'); assert.equal(result.operations[0].generation, 4); assert.equal(result.operations[0].shared, true); });
test('schema property names and default responses are interpreted by context', () => { const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {/things: {get: {responses: {default: {$ref: "#/components/responses/Missing"}}}}}\ncomponents: {schemas: {Thing: {type: object, properties: {example: {$ref: "#/components/schemas/Missing"}}}}}'); const result = analyse({ root: r.id, snapshot: 's', resources: [r] }); assert.equal(result.references.length, 2); assert.equal(result.status, 'invalid'); assert.equal(result.findings.filter(d => d.code === 'reference.missing').length, 2); });
test('semantic type errors are contract diagnostics instead of helper crashes', () => { const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {/things: {get: {parameters: wrong, responses: {200: {description: OK}}}}}'); const result = analyse({ root: r.id, snapshot: 's', resources: [r] }); assert.equal(result.status, 'invalid'); assert(result.findings.some(d => d.code === 'parameter.container.type')); });
test('multiline descriptions and block sequence fields preserve valid indentation', () => { let r = resource('info: {title: A}\nparameters:\n  - name: q\n    in: query\n    description: short\n'); r.text = apply(r, [{ kind: 'set', pointer: '/parameters/0/description', value: 'first\nsecond' }, { kind: 'set', pointer: '/parameters/0/required', value: false }]); const d = new SourceDocument(r.text, r.id); assert.equal(d.node('/parameters/0/description').value, 'first\nsecond'); assert.equal(d.node('/parameters/0/required').value, false); });
test('raw JSON examples retain numeric lexemes in both source formats', () => {
    for (const format of ['yaml', 'json']) {
        const r = resource(format === 'yaml' ? 'info: {title: A}\nexample: null\n' : '{"info":{"title":"A"},"example":null}', format);
        r.text = apply(r, [{ kind: 'setExample', pointer: '/example', raw: '{ "integer": 9007199254740993, "number": 1.00 }' }]);
        assert(r.text.includes('9007199254740993'));
        assert(r.text.includes('1.00'));
        new SourceDocument(r.text, r.id);
    }
});
test('optional operation responses are not a legacy validity requirement', () => {
    for (const version of ['3.1.2', '3.2.1']) {
        const r = resource(`openapi: ${version}\ninfo: {title: A, version: "1"}\npaths: {/things: {get: {}}}`);
        assert.equal(analyse({ root: r.id, snapshot: 's', resources: [r] }).status, 'complete');
        r.text = r.text.replace('get: {}', 'get: {responses: {}}');
        const result = analyse({ root: r.id, snapshot: 's', resources: [r] });
        assert.equal(result.status, 'invalid');
        assert(result.findings.some(d => d.code === 'operation.responses.empty'));
    }
});
test('custom operation relocation keeps the actual containing path', () => {
    const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {/things: {additionalOperations: {COPY: {summary: authored}}}}');
    const original = r.text, text = move(r, {method:'get',path:'/other'}, '/paths/~1things/additionalOperations/COPY');
    const doc = new SourceDocument(text, r.id);
    assert.equal(doc.node('/paths/~1other/get/summary').value, 'authored');
    assert.equal(doc.nodes.has('/paths/~1things/additionalOperations/COPY'), false);
    assert.equal(r.text, original);
});
test('embedded schema resource pointers resolve relative to their resource root', () => {
    const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {}\ncomponents: {schemas: {Thing: {$id: "embedded.json", $ref: "#/properties/Other", examples: [{"$ref": "payload"}]}}}');
    const result = analyse({ root: r.id, snapshot: 's', resources: [r] });
    assert.equal(result.status, 'invalid');
    assert.equal(result.references.length, 1);
    assert.equal(result.references[0].resolution, 'missing');
    assert.equal(result.references[0].targetResource, r.id);
    assert.equal(result.references[0].targetRange, undefined);
    assert.equal(result.references[0].resource, r.id);
    assert(result.findings.some(d => d.code === 'reference.missing'));
    r.text = r.text.replace('$ref: "#/properties/Other",', '$ref: "#/properties/Other", properties: {Other: false},');
    const valid = analyse({ root: r.id, snapshot: 's2', resources: [r] });
    assert.equal(valid.status, 'complete');
    assert.equal(valid.references[0].targetResource, r.id);
    assert.equal(valid.references[0].targetPointer, '/components/schemas/Thing/properties/Other');
});
test('method change within the same path preserves inherited context and siblings', () => {
    const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {/things: {parameters: [{name: q, in: query, schema: {type: string}}], get: {summary: authored}, post: {summary: sibling}}}');
    const text = move(r, {method:'query',path:'/things'}, '/paths/~1things/get');
    assert.equal(text, r.text.replace('get: {summary: authored}', 'query: {summary: authored}'));
});
test('referenced response and parameter fragments receive context-specific structural checks', () => {
    const r = resource('openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {/things: {get: {parameters: [{$ref: "parts.yaml#/Parameter"}], responses: {200: {$ref: "parts.yaml#/Response"}}}}}');
    const fragment = { id: 'file:///tmp/parts.yaml', text: 'Parameter: {in: query, schema: {type: string}}\nResponse: {description: 12}', generation: 1, identity: 'p' };
    const result = analyse({ root: r.id, snapshot: 's', resources: [r, fragment] });
    assert.equal(result.status, 'invalid');
    const findings = result.findings.filter(d => d.code.startsWith('reference.target.'));
    assert(findings.length >= 2);
    assert(findings.some(d => d.code === 'reference.target.required'));
    assert(findings.some(d => d.code === 'reference.target.type'));
    assert(findings.every(d => d.resource === fragment.id));
    assert(findings.some(d => d.pointer.startsWith('/Parameter')));
    assert(findings.some(d => d.pointer.startsWith('/Response')));
});
test('native example projections retain authored JSON numeric lexemes',()=>{
 for(const format of ['yaml','json']){const r=resource(format==='yaml'?'openapi: 3.2.1\ninfo: {title: A, version: "1"}\npaths: {/things: {get: {responses: {200: {content: {application/json: {example: {id: 9007199254740993, value: 1.00}}}}}}}}':'{"openapi":"3.2.1","info":{"title":"A","version":"1"},"paths":{"/things":{"get":{"responses":{"200":{"content":{"application/json":{"example":{"id":9007199254740993,"value":1.00}}}}}}}}}',format);const result=analyse({root:r.id,snapshot:'s',resources:[r]});const text=result.operations[0].exampleTexts['200']['application/json'];assert(text.includes('9007199254740993'));assert(text.includes('1.00'));}
});
test('schema references retain boolean targets, siblings and native occurrence provenance', () => {
 const r=resource(JSON.stringify({openapi:'3.2.1',info:{title:'T',version:'1'},paths:{'/x':{get:{responses:{'200':{description:'OK',content:{'application/json':{schema:{$ref:'#/components/schemas/Never',description:'authored sibling',maxLength:5}}}}}}}},components:{schemas:{Never:false}},tags:[{name:'data',metadata:{$ref:'not-a-dependency.yaml'}}]}),'json');
 const input={root:r.id,snapshot:'s',resources:[r]},before=r.text,result=analyse(input),pointer='/paths/~1x/get/responses/200/content/application~1json/schema';
 assert.equal(result.references.filter(x=>x.value==='not-a-dependency.yaml').length,0);
 const reference=result.references.find(value=>value.pointer===pointer+'/$ref');assert(reference);
 assert.equal(reference.contextKind,'schema');assert.equal(reference.resolution,'resolved');assert.equal(reference.targetResource,r.id);assert.equal(reference.targetPointer,'/components/schemas/Never');
 const {inspect}=require('./dist/model.cjs'),use=inspect({...input,resource:r.id,pointer,contextKind:'schema'}),target=inspect({...input,resource:r.id,pointer:reference.targetPointer,contextKind:'schema'}),doc=new SourceDocument(r.text,r.id);
 const tags=result.otherRootObjects.find(value=>value.name==='tags');assert.equal(tags.resource,r.id);assert.equal(tags.pointer,'/tags');assert.deepEqual(tags.range,doc.dataNode('/tags').range);
 assert.equal(use.kind,'schema');assert.equal(use.schemaReferenceSiblings,true);
 assert.equal(use.fields.find(field=>field.name==='description').value,'authored sibling');assert.equal(use.fields.find(field=>field.name==='maxLength').value,5);
 assert.equal(target.kind,'schema');assert.equal(target.nodeKind,'boolean');assert.equal(doc.dataJson(target.pointer),'false');assert.deepEqual(target.range,doc.dataNode(target.pointer).range);assert.deepEqual(reference.targetRange,target.range);
 const source=result.operations[0].details[pointer];assert.equal(source.resource,r.id);assert.equal(source.pointer,pointer);assert.deepEqual(source.range,doc.dataNode(pointer).range);
 assert.deepEqual({...result.operations[0].value.responses['200'].content['application/json'].schema},{$ref:'#/components/schemas/Never',description:'authored sibling',maxLength:5});assert.equal(r.text,before);
});
test('OpenAPI 3.2 self identity never guesses a retrieval-relative reference as complete', () => {
 const r=resource(JSON.stringify({openapi:'3.2.1',$self:'https://contracts.example/api/root',info:{title:'T',version:'1'},paths:{},components:{schemas:{X:{$ref:'defs.yaml#/X'}}}}),'json');
 const part={id:'file:///tmp/defs.yaml',text:'{"X":false}',generation:1,identity:'x'};
 const result=analyse({root:r.id,snapshot:'s',resources:[r,part]});
 assert.equal(result.complete,false); assert.equal(result.status,'incomplete'); assert(!result.references.some(x=>x.targetResource===part.id));
});
test('moving to a path with context requires an explicit inheritance decision', () => {
 const r=resource('openapi: 3.1.2\ninfo: {title: T, version: "1"}\npaths:\n  /a:\n    get: {summary: original}\n  /b:\n    servers: [{url: /other}]\n    parameters: [{name: q, in: query, schema: {type: string}}]\n    post: {}\n');
 assert.throws(()=>move(r,{method:'get',path:'/b',context:undefined},'/paths/~1a/get'),error=>error.code==='edit.path.context');
 const moved=move(r,{method:'get',path:'/b',context:'destination'},'/paths/~1a/get');
 assert(moved.includes('servers: [{url: /other}]')); assert(moved.includes('post: {}'));
});
test('current CST scope outside a malformed sibling remains surgically editable',()=>{
 const r=resource('openapi: "3.1.2"\ninfo: {title: Original, version: "1"}\npaths: {}\ncomponents:\n  schemas:\n    Broken: [unclosed\n');
 const result=analyse({root:r.id,snapshot:'partial',resources:[r]});
 assert.equal(result.info.syntaxSafe,true);assert.equal(result.status,'invalid');assert.equal(result.complete,false);
 assert(result.findings.some(d=>d.category==='syntax'));
 const changed=apply(r,[{kind:'set',pointer:'/info/title',value:'Corrected'}],'/info');
 assert.equal(new SourceDocument(changed,r.id,true).node('/info/title').value,'Corrected'); assert(changed.endsWith('Broken: [unclosed\n'));
 assert.throws(()=>apply(r,[{kind:'set',pointer:'/components/schemas/Broken',value:{type:'string'}}],'/components'),/scope|syntax/i);
});
test('3.2 media type components and streaming item schemas retain reference ownership',()=>{
 const r=resource(JSON.stringify({openapi:'3.2.1',info:{title:'Media',version:'1'},paths:{},components:{mediaTypes:{Stream:{itemSchema:{$ref:'item.yaml'},example:{$ref:'payload data'}}}}}),'json');
 const item={id:'file:///tmp/item.yaml',text:'type: object\nproperties: {name: {type: string}}\n',generation:1,identity:'item'};
 const result=analyse({root:r.id,snapshot:'media',resources:[r,item]});
 assert.equal(result.status,'complete');assert.equal(result.references.length,1);assert.equal(result.references[0].pointer,'/components/mediaTypes/Stream/itemSchema/$ref');assert.equal(result.references[0].targetResource,item.id);
});
test('operation insertion refuses referenced destinations and aliases retain occurrence locations',()=>{
 const r=resource('openapi: 3.1.2\ninfo: {title: A, version: "1"}\npaths:\n  /a: {$ref: path.yaml}\n');
 assert.throws(()=>apply(r,[{kind:'set',pointer:'/paths/~1a/post',value:{}}]),/ownership|reference/);
 const anchored=resource('openapi: 3.1.2\ninfo: {title: A, version: "1"}\npaths:\n  /a: &path {get: {summary: Authored}}\n  /b: *path\n');
 const result=analyse({root:anchored.id,snapshot:'alias',resources:[anchored]});
 assert(result.operations.every(o=>o.shared));assert(result.operations[1].range[0]>anchored.text.indexOf('/b:'));assert.equal(apply(r,[{kind:'set',pointer:'/info/title',value:'B'}]).includes('$ref: path.yaml'),true);
});
const ordinaryGraph=input=>createGraph(input,'ordinary');
const ordinaryCapture=(root='file:///capture/root.json')=>({root,snapshot:'capture',resources:[{id:root,generation:4,identity:'owned',hasBom:false,text:JSON.stringify({openapi:'3.2.1',info:{title:'Captured graph',version:'1'},paths:{},components:{schemas:{Record:{type:'string'}}},'x-data':{type:'integer'}})}]});
test('planner intent is the conservative default even for ordinary-shaped immutable input',()=>{
 const input=ordinaryCapture('file:///capture/planner-default.json'),first=createGraph(input),next=createGraph(input);
 assert.notEqual(first.graph,next.graph);assert.notEqual(createGraph(input,'planner').graph,first.graph);
 const ordinary=ordinaryGraph(input);assert.equal(ordinaryGraph(input).graph,ordinary.graph);assert.notEqual(ordinary.graph,first.graph);
 assert.deepEqual([...ordinary.graph.interpretedScopes()],[...first.graph.interpretedScopes()]);
});
test('ordinary immutable captures reuse a contextual graph without caching request output',()=>{
 const input=ordinaryCapture(),first=ordinaryGraph(input),next=ordinaryGraph(structuredClone({...input,snapshot:'new-request'}));
 assert.equal(first.graph,next.graph);assert.equal(first.docs,next.docs);
 const result=require('./dist/model.cjs').inspect({...input,snapshot:'current',resource:input.root,pointer:'/components/schemas/Record'});
 assert.equal(result.snapshot,'current');assert.equal(result.generation,4);
});
test('derived text cannot reuse its original contextual graph under inherited generation and identity',()=>{
 const input=ordinaryCapture('file:///capture/derived.json'),before=ordinaryGraph(input);
 const derived={...input,resources:input.resources.map(resource=>({...resource,text:resource.text.replace('"type":"string"','"type":"integer"')}))};
 const after=ordinaryGraph(derived);assert.notEqual(before.graph,after.graph);
 assert.equal(before.docs.get(input.root).dataNode('/components/schemas/Record/type').value,'string');
 assert.equal(after.docs.get(input.root).dataNode('/components/schemas/Record/type').value,'integer');
 assert.equal(ordinaryGraph(input).graph,before.graph);
});
test('contextual captures retain ordered aliases and exact transaction metadata without retaining callers',()=>{
 const input=ordinaryCapture('file:///capture/metadata.json');input.resources[0].aliases=['https://first.invalid/api.json','https://second.invalid/api.json'];
 const before=ordinaryGraph(input),base=before.graph.scope(input.root,'').base;
 input.resources[0].aliases.reverse();const reordered=ordinaryGraph(input);assert.notEqual(before.graph,reordered.graph);assert.notEqual(reordered.graph.scope(input.root,'').base,base);
 assert.equal(before.graph.scope(input.root,'').base,base);
 for(const field of [{generation:5},{identity:'new-owner'},{hasBom:true}])assert.notEqual(ordinaryGraph({...input,resources:input.resources.map(resource=>({...resource,...field}))}).graph,reordered.graph);
});
test('ordinary contextual graphs preserve root interpretation and complete resource membership/order',()=>{
 const first=ordinaryCapture('file:///capture/modern.json'),legacy=ordinaryCapture('file:///capture/restricted.json');
 legacy.resources[0].text=legacy.resources[0].text.replace('3.2.1','3.0.4');
 const fragment={id:'file:///capture/model.json',generation:1,text:'{"Value":{"type":"string"}}'};
 for(const input of [first,legacy])input.resources[0].text=input.resources[0].text.replace('"Record":{"type":"string"}','"Record":{"$ref":"model.json#/Value"}');
 const resources=[...first.resources,...legacy.resources,fragment],modern=ordinaryGraph({...first,resources}),restricted=ordinaryGraph({...legacy,resources});
 assert.notEqual(modern.graph,restricted.graph);assert.equal(modern.docs.get(fragment.id),restricted.docs.get(fragment.id));
 assert.equal(modern.graph.scopeAs(fragment.id,'/Value','schema').family,'3.2');assert.equal(restricted.graph.scopeAs(fragment.id,'/Value','schema').family,'3.0');
 const reversed=ordinaryGraph({...first,resources:[...resources].reverse()});assert.notEqual(reversed.graph,modern.graph);assert.deepEqual([...reversed.docs.keys()],resources.map(resource=>resource.id).reverse());
 const added=ordinaryGraph({...first,resources:[...resources,{id:'file:///capture/extra.json',generation:0,text:'{}'}]});assert.notEqual(added.graph,modern.graph);assert(added.docs.has('file:///capture/extra.json'));
});
test('explicit occurrences never alias ordinary cached interpretations',()=>{
 const input=ordinaryCapture('file:///capture/seeded.json'),ordinary=ordinaryGraph(input);
 const occurrences=[{resource:input.root,pointer:'/x-data',kind:'schema'}];
 const explicit=ordinaryGraph({...input,occurrences});assert.notEqual(explicit.graph,ordinary.graph);assert.notEqual(ordinaryGraph({...input,occurrences}).graph,explicit.graph);
 assert.equal(ordinaryGraph(input).graph,ordinary.graph);
});
test('context hits still reject malformed captures and validate fresh external example packets',()=>{
 const input=ordinaryCapture('file:///capture/examples.json'),first=ordinaryGraph(input);
 assert.throws(()=>ordinaryGraph({...input,resources:input.resources.map(resource=>({...resource,aliases:{}}))}),TypeError);
 assert.throws(()=>ordinaryGraph({...input,exampleResources:[{}]}),error=>error.code==='example.resource.protocol');
 const {createHash}=require('node:crypto'),packet=text=>{const bytes=Buffer.from(text);return {version:1,id:'file:///capture/payload.bin',identity:createHash('sha256').update(bytes).digest('hex'),generation:1,aliases:[],state:'available',base64:bytes.toString('base64'),byteLength:bytes.length};};
 const a=ordinaryGraph({...input,exampleResources:[packet('first')]}),b=ordinaryGraph({...input,exampleResources:[packet('second')]});
 assert.equal(a.graph,first.graph);assert.equal(b.graph,first.graph);assert.notEqual(a.exampleResources,b.exampleResources);
 assert.equal(Buffer.from(a.exampleResources.packets()[0].base64,'base64').toString(),'first');assert.equal(Buffer.from(b.exampleResources.packets()[0].base64,'base64').toString(),'second');
});
test('inherited seeds and accessor captures cannot pollute an ordinary contextual graph',()=>{
 const input=ordinaryCapture('file:///capture/noncanonical.json'),ordinary=ordinaryGraph(input);
 const occurrences=[{resource:input.root,pointer:'/x-data',kind:'schema'}];
 const inherited=Object.assign(Object.create({occurrences}),input),seeded=ordinaryGraph(inherited);
 assert.notEqual(seeded.graph,ordinary.graph);assert(seeded.graph.scopeAs(input.root,'/x-data','schema'));
 const helper=require.resolve('./dist/model.cjs');delete require.cache[helper];
 const cold=require(helper).createGraph(inherited,'ordinary');assert.deepEqual([...seeded.graph.interpretedScopes()],[...cold.graph.interpretedScopes()]);
 const rootAccessor={...input};Object.defineProperty(rootAccessor,'root',{get:()=>input.root,enumerable:true});
 const resourcesAccessor={...input};Object.defineProperty(resourcesAccessor,'resources',{get:()=>input.resources,enumerable:true});
 const resourceAccessor=[...input.resources];Object.defineProperty(resourceAccessor,'0',{get:()=>input.resources[0],enumerable:true});
 const aliases=['https://alias.invalid/api.json'];Object.defineProperty(aliases,'0',{get:()=> 'https://alias.invalid/api.json',enumerable:true});
 const hiddenText={...input.resources[0]};Object.defineProperty(hiddenText,'text',{value:hiddenText.text,enumerable:false});
 const nonPlain=Object.assign(Object.create({}),input);
 for(const capture of [rootAccessor,resourcesAccessor,{...input,resources:resourceAccessor},{...input,resources:[{...input.resources[0],aliases}]},{...input,resources:[hiddenText]},nonPlain]){
  const first=ordinaryGraph(capture),next=ordinaryGraph(capture);assert.notEqual(first.graph,next.graph);
 }
 assert.equal(ordinaryGraph(input).graph,ordinary.graph);assert.equal(ordinary.graph.scopeAs(input.root,'/x-data','schema'),undefined);
});
test('reference projections cannot mutate captured dynamic candidates or later results',()=>{
 const root='file:///capture/immutable-references.json',input={root,snapshot:'immutable',resources:[{id:root,generation:1,text:JSON.stringify({openapi:'3.2.1',info:{title:'Immutable references',version:'1'},paths:{},components:{schemas:{
  A:{$id:'https://immutable.invalid/a',$dynamicAnchor:'node',type:'string'},B:{$id:'https://immutable.invalid/b',$dynamicAnchor:'node',type:'integer'},Use:{$dynamicRef:'https://immutable.invalid/a#node'},
 }}})}]};
 const before=analyse(input),expected=JSON.stringify(before),projected=before.references.find(reference=>reference.dynamic);
 assert(projected);assert.equal(projected.dynamic.candidates.length,2);
 assert.throws(()=>projected.dynamic.candidates.push({resource:root,pointer:'/x-injected',kind:'schema'}),TypeError);
 assert.equal(Reflect.set(projected.dynamic,'anchor','changed'),false);
 assert.equal(Reflect.set(projected.dynamic.candidates[0],'pointer','/x-injected'),false);
 const page=require('./dist/model.cjs').inspect({...input,resource:root,pointer:'/components/schemas/Use'});
 assert.equal(Reflect.set(page.references[0].dynamic.candidates[0],'pointer','/x-injected'),false);
 assert.equal(JSON.stringify(analyse(input)),expected);assert.equal(ordinaryGraph(input).graph.references.find(reference=>reference.dynamic).dynamic.anchor,'node');
});
test('context cache eviction and worker-module replacement retain cold semantic results',()=>{
 const input=ordinaryCapture('file:///capture/evicted.json'),before=ordinaryGraph(input),shape=context=>({family:context.family,scopes:[...context.graph.scopes.values()],references:context.graph.references});
 for(let index=0;index<5;index++)ordinaryGraph(ordinaryCapture('file:///capture/eviction-'+index+'.json'));
 const evicted=ordinaryGraph(input);assert.notEqual(evicted.graph,before.graph);assert.deepEqual(shape(evicted),shape(before));
 const helper=require.resolve('./dist/model.cjs');delete require.cache[helper];const fresh=require(helper).createGraph(input,'ordinary');
 assert.notEqual(fresh.graph,evicted.graph);assert.deepEqual(shape(fresh),shape(before));
});

test('cached ordinary analysis preserves partial syntax, limit, missing dependency and unsupported-root findings',()=>{
 const root='file:///capture/partial.json',dependency='file:///capture/dependency.json';
 const text=JSON.stringify({openapi:'3.2.1',info:{title:'Partial capture',version:'1'},paths:{},components:{schemas:{Use:{$ref:'dependency.json#/Value'}}}});
 const base={root,snapshot:'same-findings',resources:[{id:root,text,generation:1}]};
 const cases=[
  {...base,resources:[...base.resources,{id:dependency,text:'{"Value": [',generation:1}]},
  {...base,resources:[...base.resources,{id:dependency,text:' '.repeat(16*1024*1024+1),generation:1}]},
  base,
  {...base,resources:[{...base.resources[0],text:text.replace('3.2.1','9.0.0')}]},
 ];
 for(const [index,input] of cases.entries()){
  const before=analyse(input),warm=analyse(structuredClone(input));assert.deepEqual(warm,before);
  assert(before.findings.length>0);assert.notEqual(before.status,'complete');
  assert(before.findings.some(finding=>finding.code===['json.syntax','limit.bytes','reference.unavailable','version.unsupported'][index]));
  const helper=require.resolve('./dist/model.cjs');delete require.cache[helper];const cold=require(helper).analyse(input);
  assert.deepEqual(cold,before);
 }
});

test('dependency acquisition follows native roles without running structural presentation',()=>{
 const root='file:///acquisition/root.json',input={root,snapshot:'requirements',resources:[{id:root,generation:1,text:JSON.stringify({openapi:'3.2.1',paths:{},components:{
  schemas:{Use:{$ref:'part.json#/Node'}},examples:{Payload:{externalValue:'payload.bin'}},
 },'x-data':{$ref:'literal.json',externalValue:'literal.bin'}})}]};
 const acquired=acquireSources(input);
 assert.equal(acquired.snapshot,input.snapshot);assert.equal(acquired.rootParsed,true);assert.deepEqual(acquired.roots,[root]);
 assert.deepEqual(acquired.references.map(reference=>[reference.pointer,reference.targetResource]),[['/components/schemas/Use','file:///acquisition/part.json']]);
 assert.deepEqual(acquired.externalExamples.map(example=>example.targetResource),['file:///acquisition/payload.bin']);
 assert(acquired.findings.some(finding=>finding.code==='reference.unavailable'));
 assert(!acquired.findings.some(finding=>finding.code.startsWith('structure.')));
 for(const field of ['operations','components','authoring','categories','info','coverage','versions'])assert(!Object.hasOwn(acquired,field));
 assert(analyse(input).findings.some(finding=>finding.code==='structure.required'),'The final presentation still checks the missing Info Object');
 const supplied={...input,resources:[...input.resources,{id:'file:///acquisition/part.json',generation:1,text:'{"Node":{"type":"string"}}'}]};
 assert.equal(acquireSources(supplied).references[0].resolution,'resolved');
 assert.deepEqual(acquireSources(supplied),acquireSources(structuredClone(supplied)));
});
test('acquisition retains syntax and declaration feedback while partial dependencies stay captured',()=>{
 const root='file:///acquisition/partial.json',dependency='file:///acquisition/broken.json';
 const input={root,snapshot:'partial-requirements',resources:[{id:root,generation:1,text:JSON.stringify({openapi:'3.2.1',info:{title:'Partial',version:'1'},paths:{},components:{schemas:{Use:{$ref:'broken.json#/Value'}}}})},{id:dependency,generation:1,text:'{"Value": ['}]};
 const acquired=acquireSources(input);assert.equal(acquired.rootParsed,true);
 assert(acquired.findings.some(finding=>finding.code==='json.syntax'&&finding.resource===dependency));
 assert.equal(acquired.references[0].resolution,'resolved');assert.equal(acquired.references[0].targetResource,dependency);
 assert(!acquired.findings.some(finding=>finding.code==='schema.type'));assert(analyse(input).findings.some(finding=>finding.code==='schema.type'));
 const broken=acquireSources({...input,resources:[{...input.resources[0],text:''}]});
 assert.equal(broken.rootParsed,false);assert.deepEqual(broken.references,[]);assert(broken.findings.some(finding=>finding.code==='json.syntax'));
 const unsupported=acquireSources({...input,resources:[{...input.resources[0],text:input.resources[0].text.replace('3.2.1','9.0.0')}]});
 assert.equal(unsupported.rootParsed,true);assert.deepEqual(unsupported.references,[]);assert(unsupported.findings.some(finding=>finding.code==='version.unsupported'));
});

for (const kind of ['schema', 'self'])
 for (const relative of [false, true])
  for (const retrievalFirst of [false, true])
   for (const reverse of [false, true])
    test(`configured ${kind} aliases select actual retrieval relative=${relative} retrievalFirst=${retrievalFirst} reverse=${reverse}`,()=>{
     const root='file:///configured/root.json',physical=kind==='self'?root:'file:///configured/model.json';
     const retrieval=`https://${retrievalFirst?'a':'z'}.invalid/contracts/${relative?(retrievalFirst?'a':'z'):'source'}.json`;
     const declared=relative?`${retrievalFirst?'z':'a'}.json`:`https://${retrievalFirst?'z':'a'}.invalid/model.json`;
     const identity=new URL(declared,retrieval).href,child=new URL('child.json',identity).href;
     const value=kind==='self'?{openapi:'3.2.1',$self:declared,info:{title:'Configured',version:'1'},paths:{},components:{schemas:{Use:{$ref:'child.json'}}}}:{$id:declared,type:'integer',$ref:'child.json'};
     const aliases=[retrieval,identity].sort();if(reverse)aliases.reverse();
     const input={root,snapshot:'provisional',unorderedAliases:[physical],resources:[...(kind==='schema'?[{id:root,generation:1,text:JSON.stringify({openapi:'3.2.1',info:{title:'Configured',version:'1'},paths:{},components:{schemas:{Use:{$ref:retrieval}}}})}]:[]),{id:physical,generation:2,text:JSON.stringify(value),aliases}]};
     const before=structuredClone(input),result=acquireSources(input);
     assert.equal(result.snapshot,'provisional');assert.equal(result.rootParsed,true);
     assert.deepEqual(result.aliasOrders,[{resource:physical,aliases:[retrieval,identity]}]);
     assert(result.references.some(reference=>reference.resource===physical&&reference.targetResource===child));
     const final={root,resources:input.resources.map(resource=>resource.id===physical?{...resource,aliases:result.aliasOrders[0].aliases}:resource)};
     const admitted=createGraph(input,'ordinary',undefined,new Set([physical])),context=createGraph(final,'ordinary');
     assert.equal(context.graph,admitted.graph,'Final feedback reuses the graph admitted with canonical aliases');
     assert.equal(context.graph.retrievals.get(physical),retrieval);
     assert.equal(context.graph.scopeAs(physical,'',kind==='self'?'root':'schema').base,identity);
     assert.equal(createGraph(final,'ordinary').graph,context.graph,'The canonical final capture reuses the admitted graph');
     assert.deepEqual(input,before,'Acquisition must not mutate the caller or establish its final snapshot identity');
    });
test('native self selection ignores a literal root id that would invent another candidate',()=>{
 const root='file:///configured/native.json',retrieval='https://z.invalid/source.json',identity='https://a.invalid/document.json';
 const input={root,resources:[{id:root,generation:1,aliases:[identity,retrieval],text:JSON.stringify({openapi:'3.2.1',$self:identity,$id:retrieval,info:{title:'Native roles',version:'1'},paths:{}})}],unorderedAliases:[root]};
 assert.deepEqual(acquireSources(input).aliasOrders,[{resource:root,aliases:[retrieval,identity]}]);
});
test('an actual independent root Schema role authorizes its id beside native self',()=>{
 const root='file:///configured/dual.json',retrieval='https://z.invalid/source.json',identity='https://a.invalid/document.json',schema='https://schemas.invalid/root';
 const input={root,resources:[{id:root,generation:1,aliases:[schema,identity,retrieval],text:JSON.stringify({openapi:'3.2.1',$self:identity,$id:schema,info:{title:'Two actual roles',version:'1'},paths:{},components:{schemas:{Whole:{$ref:retrieval}}}})}],unorderedAliases:[root]};
 const result=acquireSources(input);assert.deepEqual(result.aliasOrders,[{resource:root,aliases:[retrieval,identity,schema]}]);
 const graph=createGraph({root,resources:input.resources.map(resource=>({...resource,aliases:result.aliasOrders[0].aliases}))}).graph;
 assert.equal(graph.scopeAs(root,'','root').base,identity);assert.equal(graph.scopeAs(root,'','schema').base,schema);
});
for(const mode of ['unrelated','literal-id','legacy-id','restricted-id'])
 test(`configured aliases reject ${mode} as a second retrieval base`,()=>{
  const root='file:///configured/rejected.json',model='file:///configured/rejected-model.json',retrieval='https://a.invalid/source.json',identity='https://z.invalid/model.json';
  const native=mode==='literal-id',version=mode==='restricted-id'?'3.0.4':'3.2.1',value={openapi:version,info:{title:'Reject ambiguity',version:'1'},paths:{},...(native?{$id:identity}:{components:{schemas:{Use:{$ref:retrieval}}}})};
  const physical=native?root:model,aliases=[retrieval,identity],fragment=mode==='legacy-id'?{id:identity,type:'integer'}:mode==='restricted-id'?{$id:identity,type:'integer'}:{type:'integer'};
  const input={root,unorderedAliases:[physical],resources:[{id:root,generation:1,text:JSON.stringify(value),...(native?{aliases}:{})},...(!native?[{id:model,generation:1,aliases,text:JSON.stringify(fragment)}]:[])]};
  assert.throws(()=>acquireSources(input),error=>error.code==='resource.base.ambiguous');
 });
test('configured alias markers cannot alter the ordinary ordered alias contract',()=>{
 const input=ordinaryCapture('file:///configured/ordered.json');input.resources[0].aliases=['https://a.invalid/entry.json','https://z.invalid/entry.json'];
 const before=createGraph(input,'ordinary').graph.retrievals.get(input.root);input.resources[0].aliases.reverse();
 assert.equal(before,'https://a.invalid/entry.json');assert.equal(createGraph(input,'ordinary').graph.retrievals.get(input.root),'https://z.invalid/entry.json');
});

test('configured declaration edits retain physical syntax feedback and revalidate repaired text',()=>{
 const root='file:///configured/edit-root.json',model='file:///configured/edit-model.json',retrieval='https://z.invalid/contracts/source.json',identity='https://z.invalid/contracts/model.json';
 const source={id:model,generation:1,aliases:[identity,retrieval],text:'{"$id":"model.json","type":"integer"}'};
 const input={root,unorderedAliases:[model],resources:[{id:root,generation:1,text:JSON.stringify({openapi:'3.2.1',info:{title:'Editable',version:'1'},paths:{},components:{schemas:{Use:{$ref:retrieval}}}})},source]};
 assert.deepEqual(acquireSources(input).aliasOrders,[{resource:model,aliases:[retrieval,identity]}]);
 const broken={...input,resources:input.resources.map(resource=>resource.id===model?{...resource,generation:2,text:'{"$id":'}:resource)},pending=acquireSources(broken);
 assert.deepEqual(pending.aliasOrders,[{resource:model,aliases:[]}]);
 assert(pending.findings.some(finding=>finding.resource===model&&finding.category==='syntax'));
 const feedback=analyse({root,resources:broken.resources.map(resource=>resource.id===model?{...resource,aliases:[]}:resource)});
 assert.equal(feedback.complete,false);assert(feedback.findings.some(finding=>finding.resource===model&&finding.category==='syntax'));
 assert(pending.references.some(reference=>reference.targetResource===retrieval&&reference.resolution==='unavailable'));
 const changed={...input,resources:input.resources.map(resource=>resource.id===model?{...resource,generation:3,text:'{"$id":"changed.json","type":"integer"}'}:resource)};
 assert.throws(()=>acquireSources(changed),error=>error.code==='resource.base.ambiguous');
 assert.deepEqual(acquireSources(input).aliasOrders,[{resource:model,aliases:[retrieval,identity]}]);
 assert.equal(source.text,'{"$id":"model.json","type":"integer"}');
});

test('unordered admission does not reuse a cached ordered graph with another retrieval',()=>{
 const root='file:///configured/cache-self.json',retrieval='https://z.invalid/source.json',identity='https://a.invalid/native.json';
 const resource={id:root,generation:1,aliases:[identity,retrieval],text:JSON.stringify({openapi:'3.2.1',$self:identity,info:{title:'Cache authority',version:'1'},paths:{}})};
 const ordered=createGraph({root,resources:[resource]},'ordinary');assert.equal(ordered.graph.retrievals.get(root),identity);
 const result=acquireSources({root,resources:[resource],unorderedAliases:[root]});assert.deepEqual(result.aliasOrders,[{resource:root,aliases:[retrieval,identity]}]);
 const admitted=createGraph({root,resources:[resource]},'ordinary',undefined,new Set([root]));
 assert.notEqual(admitted.graph,ordered.graph);assert.equal(admitted.graph.retrievals.get(root),retrieval);
 assert.equal(createGraph({root,resources:[{...resource,aliases:[retrieval,identity]}]},'ordinary').graph,admitted.graph);
});
for(const restricted of [false,true])test(`native self and independent relative schema id retain actual dialect restriction=${restricted}`,()=>{
 const root='file:///configured/relative-roles.json',retrieval='https://contracts.invalid/source.json',identity='https://contracts.invalid/native.json',schema='https://contracts.invalid/schema.json';
 const resource={id:root,generation:1,aliases:[schema,identity,retrieval],text:JSON.stringify({openapi:'3.2.1',$self:'native.json',$id:'schema.json',...(restricted?{$schema:'https://spec.openapis.org/oas/3.0/dialect'}:{}),info:{title:'Actual relative roles',version:'1'},paths:{},components:{schemas:{Whole:{$ref:retrieval}}}})};
 const input={root,resources:[resource],unorderedAliases:[root]},result=acquireSources(input);
 assert.deepEqual(result.aliasOrders,[{resource:root,aliases:[retrieval,identity,schema]}]);
 const final={root,resources:[{...resource,aliases:result.aliasOrders[0].aliases}]},graph=createGraph(final,'ordinary').graph;
 assert.equal(graph.scopeAs(root,'','root').base,identity);assert.equal(graph.scopeAs(root,'','schema').base,schema);
 if(restricted){assert(result.findings.some(finding=>finding.code==='dialect.unsupported'));assert.equal(analyse(final).complete,false);}
});
for(const text of ['{"openapi":','{"info":{"title":"Missing version","version":"1"},"paths":{}}'])test(`primary declaration edit preserves feedback before configured fragment admission ${text}`,()=>{
 const root='file:///configured/primary-edit.json',model='file:///configured/primary-model.json',retrieval='https://z.invalid/source.json',identity='https://a.invalid/model.json';
 const input={root,unorderedAliases:[model],resources:[{id:root,generation:2,text},{id:model,generation:1,aliases:[identity,retrieval],text:JSON.stringify({$id:identity,type:'integer'})}]};
 const result=acquireSources(input);assert.equal(result.rootParsed,true);assert.deepEqual(result.aliasOrders,[{resource:model,aliases:[]}]);
 assert(result.findings.some(finding=>finding.resource===root&&(finding.category==='syntax'||finding.code==='version.missing')));
 const feedback=analyse({root,resources:input.resources.map(resource=>resource.id===model?{...resource,aliases:[]}:resource)});
 assert.equal(feedback.complete,false);
});

test('unordered canonical capture does not borrow an ordered capture with noncanonical trailing aliases',()=>{
 const root='file:///configured/cache-metadata.json',retrieval='https://z.invalid/source.json',identity='https://a.invalid/native.json',schema='https://schemas.invalid/root';
 const resource={id:root,generation:1,aliases:[retrieval,schema,identity],text:JSON.stringify({openapi:'3.2.1',$self:identity,$id:schema,info:{title:'Exact capture metadata',version:'1'},paths:{},components:{schemas:{Whole:{$ref:retrieval}}}})};
 const ordered=createGraph({root,resources:[resource]},'ordinary'),admitted=createGraph({root,resources:[resource]},'ordinary',undefined,new Set([root]));
 assert.notEqual(admitted.graph,ordered.graph);
 assert.equal(createGraph({root,resources:[{...resource,aliases:[retrieval,identity,schema]}]},'ordinary').graph,admitted.graph);
 assert.equal(createGraph({root,resources:[resource]},'ordinary').graph,ordered.graph);
});

console.log(tests + ' engine tests passed');
