import { analyse, createGraph, parseResource, Resource } from './engine';
import { fieldsForScope } from './authoring';
import { escape, segments, SourceDocument, SourceError } from './document';
import { GraphReference, supportedSchemaDialect } from './reference_graph';
import { referenceValue, securityBindings, securitySelectionScope, discriminatorBindings } from './reference_choices';
import {isNativeFamily} from './specification';
import {schemaOccurrenceForms} from './schema_value_forms';
const standard = (family: string, kind: string) => `https://spec.openapis.org/oas/v${family === '2.0' ? '2.0' : family === '3.0' ? '3.0.4' : family === '3.1' ? '3.1.2' : '3.2.1'}.html#${({ root: family === '2.0' ? 'swagger' : 'openapi', media: 'media-type', security: 'security-scheme' } as any)[kind] ?? kind}-object`;
function located(input: any, doc: SourceDocument, pointer: string, extra: any = {}) {
    const resource = (input.resources as Resource[]).find(r => r.id === doc.id)!;
    return { root: input.root, resource: doc.id, pointer, generation: resource.generation, identity: resource.identity, ...doc.dataLocation(pointer), ...extra };
}
const inRange = (caret: number, range?: number[]) => range && caret >= range[0] && caret <= range[1];
function refLocation(doc: SourceDocument, ref: GraphReference) {
    const node = doc.dataNode(ref.pointer + '/' + escape(ref.keyword));
    return ref.connection === 'security' ? node?.keyRange ?? node?.range : node?.range;
}
/** Read-only intelligence over the same immutable graph and full source. Each
 * insertion is already a captured, expected-text transaction, never a second
 * mutable editor buffer. Deliberately do not infer contexts inside data. */
export function assistSource(input: any) {
    if (input.action === 'folds') return sourceFolds(input);
    const { docs, graph } = createGraph(input,'ordinary'), doc = docs.get(input.resource);
    if (!doc || !Number.isInteger(input.caret) || input.caret < 0 || input.caret > doc.text.length)
        throw new SourceError('assist.location', 'The source position is outside this snapshot');
    const family = graph.scope(doc.id, '').family;
    if (!isNativeFamily(family))
        throw new SourceError('version.unsupported', 'Source assistance requires a supported containing OpenAPI feature family');
    const caret = input.caret, resource = (input.resources as Resource[]).find(r => r.id === doc.id)!;
    const all = [...doc.nodes.values()];
    const nodes = all.filter(n => inRange(caret, n.range)).sort((a, b) => (a.range[1] - a.range[0]) - (b.range[1] - b.range[0]));
    let node = nodes[0] ?? doc.root;
    const keyNode = all.filter(n => inRange(caret, n.keyRange)).sort((a, b) => a.keyRange![0] - b.keyRange![0])[0];
    if (keyNode)
        node = keyNode;
    if (doc.format === 'yaml' && !keyNode) {
        const prefix = doc.text.slice(doc.lineStart(caret), caret);
        if (/^ *$/.test(prefix)) {
            const candidates = all.filter(n => n.kind === 'object' && !n.flow && n.range[0] < caret && n.end <= caret && doc.indent(n.range[0]) === prefix.length && /^\s*$/.test(doc.text.slice(n.end, caret)) && graph.scopes.has(doc.id + '#' + n.pointer));
            candidates.sort((a, b) => b.range[0] - a.range[0]);
            if (candidates[0])
                node = candidates[0];
        }
    }
    const pointer = node.pointer, parts = segments(pointer), name = parts.at(-1) ?? '';
    const parentPointer = parts.length > 1 ? '/' + parts.slice(0, -1).map(escape).join('/') : '';
    // A physical spelling can have independently captured native/schema roles.
    // Select only an established enclosing interpretation, never infer a new
    // grammar from a payload's keys or retain a choice after its owner changes.
    let contextPointer=pointer;
    while(contextPointer&&graph.scopesAt(doc.id,contextPointer).length<2)
        contextPointer=contextPointer.slice(0,contextPointer.lastIndexOf('/'));
    const interpretations=graph.scopesAt(doc.id,contextPointer);
    const selectable=interpretations.length>1;
    if(input.contextKind!==undefined&&(!selectable||input.contextPointer!==contextPointer||
        !interpretations.some(scope=>scope.kind===input.contextKind)))
        throw new SourceError('assist.context.stale','The selected source interpretation is no longer captured at this caret');
    const chosen=selectable?graph.selectedScope(doc.id,contextPointer,input.contextKind):undefined;
    const owned=chosen?new Map(graph.containedScopes(chosen).map(scope=>[scope.pointer,scope])):undefined;
    const selected=(at:string)=>chosen&&(at===chosen.pointer||at.startsWith(chosen.pointer+'/'));
    const scopeAt=(at:string)=>selected(at)?owned!.get(at):graph.scopes.get(doc.id+'#'+at);
    const enclosing=(at:string)=>{
        if(!selected(at))return graph.scope(doc.id,at);
        while(true){const owner=owned!.get(at);if(owner)return owner;at=at.slice(0,at.lastIndexOf('/'));}
    };
    const scope = enclosing(pointer), parentScope = enclosing(parentPointer);
    const exact = scopeAt(pointer), parent = doc.nodes.get(parentPointer);
    const parentContext = scopeAt(parentPointer);
    const field = parent && parentContext && fieldsForScope(graph,parentScope,parent.value).find(f => f.name === name);
    const schemaDialectKnown = scope.kind !== 'schema' || supportedSchemaDialect(scope);
    const customKeyword = !field && parentContext?.kind === 'schema';
    const reference = graph.references.find(r => r.resource === doc.id && inRange(caret, refLocation(doc, r))&&
        scopeAt(r.pointer)&&graph.referencesAt(r.resource,r.pointer,scopeAt(r.pointer)!.kind).includes(r));
    const definition = reference?.resolution === 'resolved' ? located(input, docs.get(reference.targetResource!)!, reference.targetPointer!, { kind:reference.kind,dynamic: reference.dynamic }) : undefined;
    const result: any = { version: 1, producer:'busyapi-source-assistance',producerVersion:'3',snapshot: input.snapshot, root: input.root, resource: doc.id, generation: resource.generation, caret, pointer, kind: scope.kind,
        ...(chosen?{contextPointer,contextKind:chosen.kind,interpretations:interpretations.map(({kind,family,base,dialect})=>({kind,family,base,dialect}))}:{interpretations:[]}),
        help: { name: field?.name ?? name, kind: customKeyword ? 'custom-keyword' : field ? parentScope.kind : exact?.kind ?? 'data', type: schemaDialectKnown ? field?.type ?? exact?.kind ?? node.kind : 'unknown', authored: true, ...(field ? {required: field.required === true, blockedBy: field.blockedBy, prohibited: field.prohibited === true} : {}), dialect: scope.dialect, dialectKnown: schemaDialectKnown, ...(schemaDialectKnown && (field || exact) ? { standard: standard((field?parentScope:scope).family, field ? parentScope.kind : scope.kind) } : {}), ...(field?.effectiveDefault !== undefined ? { effectiveDefault: field.effectiveDefault } : {}) },
        definition, resolution: reference?.resolution, dynamic: reference?.dynamic, candidates: reference?.candidateTargets?.map(target=>located(input,docs.get(target.resource)!,target.pointer,{kind:target.kind})), completions: [] };
    if(keyNode&&parentContext?.kind==='security-requirement')
        result.help={...result.help,kind:'security-requirement',type:'array',standard:standard(parentContext.family,'security-requirement')};
    if (input.action === 'definition' || input.action === 'help')
        return result;
    if (input.action === 'usages') {
        if (!definition && !exact && !field) {
            result.usages = [];
            return result;
        }
        const target = definition ?? located(input, doc, scope.pointer);
        result.target = target;
        result.usages = graph.references.filter(r => r.resolution === 'resolved' && r.targetResource === target.resource && r.targetPointer === target.pointer&&r.kind===(definition?.kind??exact?.kind??scope.kind)).map(r => located(input, docs.get(r.resource)!, r.pointer + '/' + escape(r.keyword), { range: refLocation(docs.get(r.resource)!, r), connection: r.connection ?? r.keyword, value: r.value, dynamic: r.dynamic }));
        return result;
    }
    if (doc.issues.length && (!input.action || input.action === 'completion')) {
        const partial = incompleteKeyCompletions(doc, graph, caret, resource.generation,scopeAt);
        if (partial.length) {result.completions=partial;return result;}
    }
    if (!schemaDialectKnown || field?.prohibited || field?.blockedBy?.length) return result;
    // A scalar Schema Object in a component map or applicator array has no
    // fixed parent field. Use the same occurrence forms as Design, rather
    // than treating a boolean (or an invalid scalar being repaired) as data.
    if (!keyNode && exact?.kind === 'schema' && !field && node.kind !== 'object' && node.kind !== 'array') {
        for (const value of completionValues({schemaValueForms: schemaOccurrenceForms(graph, exact)}))
            addValue(value, JSON.stringify(value));
        return result;
    }
    // Scalar replacements use legal field options or captured schema forms.
    // Arbitrary example strings never become keys or reference applicators.
    if (!keyNode && field && node.kind !== 'object' && node.kind !== 'array') {
        let values = field.type === 'schema' ? completionValues(field) : field.options ?? (field.type === 'boolean' ? [true, false] : []);
        if (parentScope.kind === 'schema' && name === 'type') {
            values = field.schemaTypeChoices?.scalarTypes ?? [];
        }
        if(name==='defaultMapping'&&parentScope.kind==='discriminator'&&parentScope.family==='3.2'){
            for(const {target,value}of discriminatorBindings(graph,parentScope).entries)
                addValue(value,segments(target.pointer).at(-1)??target.base,located(input,docs.get(target.resource)!,target.pointer));
        }
        else if (['$ref','$dynamicRef'].includes(name) && graph.referencesAt(doc.id,parentPointer,parentScope.kind).some(r=>r.keyword===name)) {
            const expectedKind = parentScope.kind;
            const compatible = (kind: string) => expectedKind === 'schema' ? kind === 'schema' : kind === expectedKind;
            const suggestions: any[] = [];
            for (const target of graph.interpretedScopes()) {
                if (!compatible(target.kind)||target.kind!=='schema'&&target.resource===parentScope.resource&&target.pointer===parentScope.pointer)continue;
                const owner=docs.get(target.resource)!;
                if(!owner.nodes.has(target.pointer)||!owner.syntaxSafe(target.pointer))continue;
                const value=referenceValue(graph,parentScope,target,name);
                if(value===undefined)continue;
                if(suggestions.length>=20000)throw new SourceError('limit.reference.choices','Use the Reference selector to refine this large captured target set');
                suggestions.push({ value, label: segments(target.pointer).at(-1)??target.base, target: located(input, docs.get(target.resource)!, target.pointer,{kind:target.kind}) });
            }
            for (const suggestion of suggestions)
                addValue(suggestion.value, suggestion.label, suggestion.target);
        }
        else
            for (const value of values)
                addValue(value, typeof value === 'string' ? value : JSON.stringify(value));
        return result;
    }
    function addValue(value: any, label: string, target?: any) {
        if (node.shared || !doc.syntaxSafe(pointer))
            return;
        const replacement = doc.emit(value, node, node.flow), expected = doc.text.slice(...node.range);
        if (replacement === expected)
            return;
        result.completions.push({ label, type: field?.type, standard: result.help.standard, target, edits: [{ buffer: doc.id, generation: resource.generation, start: node.range[0], end: node.range[1], expected, replacement }], selection: [node.range[0] + replacement.length, node.range[0] + replacement.length] });
    }
    // Key completion is confined to a mapping in a known authored object. The
    // engine produces separators/indentation through its existing CST writer.
    let container = keyNode ? parent : node, containerPointer = keyNode ? parentPointer : pointer;
    if (container?.kind !== 'object' || container.shared || keyNode?.shared || keyNode?.keyShared || !doc.syntaxSafe(containerPointer))
        return result;
    const context = scopeAt(containerPointer);
    if (!context || context.kind.endsWith('-map') || context.kind.endsWith('-array'))
        return result;
    if (!keyNode && doc.format === 'yaml' && !container.flow && !/^\s*$/.test(doc.text.slice(Math.max(container.range[0] + 1, doc.text.lastIndexOf('\n', caret - 1) + 1), caret)))
        return result;
    let descriptions = fieldsForScope(graph,context,container.value);
    let prefix = '';
    if (keyNode) {
        const raw=doc.text.slice(keyNode.keyRange![0],caret);
        try {prefix=raw.startsWith('"')?JSON.parse(raw.endsWith('"')&&raw.length>1?raw:raw+'"'):raw.startsWith("'")?raw.slice(1).replace(/'$/, '').replaceAll("''", "'"):raw;}
        catch {return result;}
    }
    if(context.kind==='security-requirement'){
        const selected=keyNode?graph.scopes.get(doc.id+'#'+keyNode.pointer):context;
        const selection=selected?securitySelectionScope(graph,selected):undefined;
        if(!selection)return result;
        descriptions=securityBindings(graph,selection,{prefix}).map(binding=>({name:binding.value,type:'array',target:located(input,docs.get(binding.target.resource)!,binding.target.pointer)}));
    }
    for (const candidate of descriptions) {
        if (Object.hasOwn(container.value, candidate.name) || !candidate.name.startsWith(prefix) || candidate.prohibited || candidate.blockedBy?.length)
            continue;
        if (keyNode) {
            const range=keyNode.keyRange!, expected=doc.text.slice(...range);
            const replacement=expected.startsWith("'")?"'"+candidate.name.replaceAll("'","''")+"'":expected.startsWith('"')||doc.format==='json'?JSON.stringify(candidate.name):doc.emit(candidate.name);
            result.completions.push({label:candidate.name,type:candidate.type,standard:standard(context.family,context.kind),...(candidate.target?{target:candidate.target}:{}),edits:[{buffer:doc.id,generation:resource.generation,start:range[0],end:range[1],expected,replacement}],selection:[range[0]+replacement.length,range[0]+replacement.length]});
            continue;
        }
        const options = candidate.schemaTypeChoices?.scalarTypes ?? candidate.options;
        const choices = completionValues(candidate);
        for (const value of choices) {
            const insert = keyInsertion(doc, container, caret, candidate.name, value);
            if (!insert)
                continue;
            const replacement = insert;
            result.completions.push({ label: candidate.name + (options || candidate.type === 'boolean' || choices.length > 1 ? ' = ' + JSON.stringify(value) : ''), type: candidate.type, standard: standard(context.family, context.kind), ...(candidate.target?{target:candidate.target}:{}), edits: [{ buffer: doc.id, generation: resource.generation, start: caret, end: caret, expected: '', replacement }], selection: [caret + replacement.length, caret + replacement.length] });
        }
    }
    return result;
}

/** Folding depends only on the selected physical source and its syntax.
 * Incomplete declarations and unrelated resources cannot block a local fold. */
export function sourceFolds(input:any) {
    const resource = (input.resources as Resource[]).find(r => r.id === input.resource);
    if (!resource || !Number.isInteger(input.caret) || input.caret < 0 || input.caret > resource.text.length)
        throw new SourceError('assist.location', 'The source position is outside this snapshot');
    const doc = parseResource(resource), caret = input.caret;
    const all = doc.nodes.values();
    const from=input.from??0,to=input.to??doc.text.length,folded=input.folded??[];
    if(!Number.isInteger(from)||!Number.isInteger(to)||from<0||to<from||to>doc.text.length||
       !Array.isArray(folded)||folded.length>20000||folded.some(p=>typeof p!=='string'||p.length>16384))
        throw new SourceError('assist.folds.range','Choose bounded source folding coordinates');
    const requested=new Set<string>(folded),owners=folded.map(p=>doc.nodes.get(p)).filter(Boolean).sort((a,b)=>a.range[0]-b.range[0]||b.range[1]-a.range[1]);
    const outer:typeof owners=[];
    for(const owner of owners)if(!outer.length||owner.range[0]>=outer.at(-1)!.range[1])outer.push(owner);
    const hidden=(node:any)=>{
        let low=0,high=outer.length;
        while(low<high){const middle=(low+high)>>>1;if(outer[middle].range[1]<=node.range[0])low=middle+1;else high=middle;}
        return low<outer.length&&outer[low].range[0]<=node.range[0]&&outer[low].pointer!==node.pointer;
    };
    const folds=[];
    for(const n of all){
        const header=doc.format==='json'||n.flow?n.range[0]:n.keyRange?.[0]??n.range[0];
        if(!requested.has(n.pointer)&&(header<from||header>to||hidden(n)))continue;
        if(!['object','array'].includes(n.kind)&&!n.style?.startsWith('BLOCK_')||!doc.syntaxSafe(n.pointer))continue;
        if(!['\r','\n'].some(line=>{const at=doc.text.indexOf(line,header);return at>=0&&at<n.range[1];}))continue;
        folds.push({pointer:n.pointer,start:n.range[0],end:n.range[1],header,flow:n.flow,kind:n.kind});
        if(folds.length>20000)throw new SourceError('limit.folds','Request folds for a smaller source viewport');
    }
    return {version:1,snapshot:input.snapshot,root:input.root,resource:doc.id,generation:resource.generation,caret,pointer:'',kind:'source',completions:[],folds,from,to,complete:!doc.issues.length};
}

// A half-typed key may have no value node in the tolerant CST. Repair only an
// identified mapping hole, then prove that mapping's syntax and field context
// before offering its captured edit. The hypothetical parse is immutable;
// neither invalid siblings nor canonical source are normalized or replaced.
function incompleteKeyCompletions(doc:SourceDocument, graph:any, caret:number, generation:number,scopeAt:(pointer:string)=>any) {
    const before=doc.text.slice(0,caret), line=doc.text.slice(doc.lineStart(caret),caret);
    let start=caret,end=caret,prefix='';
    if(doc.format==='yaml') {
        const match=/^( *)([$A-Za-z][\w$-]*)$/.exec(line);
        if(!match)return [];
        if(!/^\s*$/.test(doc.text.slice(caret,doc.text.indexOf('\n',caret)<0?doc.text.length:doc.text.indexOf('\n',caret))))return [];
        prefix=match[2];start=caret-prefix.length;
    }else{
        const match=/(?:\{|,)\s*"([$A-Za-z][\w$-]*)$/.exec(before);
        if(!match)return [];
        prefix=match[1];start=caret-prefix.length-1;
        if(doc.text[caret]==='"')end++;
        const next=doc.text.slice(end).match(/^\s*(.)/s)?.[1];
        if(next!=='}'&&next!==','&&next!=='"')return [];
    }
    const containers=[...doc.nodes.values()].filter(n=>n.kind==='object'&&n.range[0]<start&&(n.range[1]>=start||doc.format==='yaml'&&/^\s*$/.test(doc.text.slice(n.end,doc.lineStart(start))))).sort((a,b)=>b.range[0]-a.range[0]);
    const container=containers[0];if(!container||container.shared)return [];
    const context=scopeAt(container.pointer);
    if(!context||context.kind.endsWith('-map')||context.kind.endsWith('-array'))return [];
    if(doc.format==='yaml'&&(container.flow||doc.indent(container.children.values().next().value?.keyRange?.[0]??container.range[0])!==line.length-prefix.length))return [];
    if(context.kind==='schema'&&!supportedSchemaDialect(context))return [];
    const completions:any[]=[];
    for(const field of fieldsForScope(graph,context,container.value)) {
        if(!field.name.startsWith(prefix)||Object.hasOwn(container.value,field.name)||field.prohibited||field.blockedBy?.length)continue;
        const options=field.schemaTypeChoices?.scalarTypes??field.options;
        const values=completionValues(field);
        for(const value of values) {
            const replacement=(doc.format==='json'?JSON.stringify(field.name):field.name)+': '+JSON.stringify(value)+(doc.format==='json'&&/^\s*"/.test(doc.text.slice(end))?',':'');
            const text=doc.text.slice(0,start)+replacement+doc.text.slice(end);
            let repaired:SourceDocument;try{repaired=new SourceDocument(text,doc.id,true);}catch{continue;}
            const pointer=container.pointer+'/'+escape(field.name);
            if(!repaired.syntaxSafe(container.pointer)||!repaired.nodes.has(pointer))continue;
            completions.push({label:field.name+(options||field.type==='boolean'||values.length>1?' = '+JSON.stringify(value):''),type:field.type,standard:standard(context.family,context.kind),edits:[{buffer:doc.id,generation,start,end,expected:doc.text.slice(start,end),replacement}],selection:[start+replacement.length,start+replacement.length]});
        }
    }
    return completions;
}
/** Reuse Design's captured occurrence policy for every Source insertion path.
 * In particular, restricted Schema Objects and Swagger Items are not modern
 * boolean schemas. Unknown dialects must not acquire guessed schema forms. */
function completionValues(field: any): any[] {
    if (field.schemaValueForms) {
        if (!field.schemaValueForms.supported) return [];
        return field.schemaValueForms.forms.flatMap((form: string) =>
            form === 'object' ? [{}] : form === 'boolean' ? [true, false] : form === 'object-array' ? [[]] : []);
    }
    return field.schemaTypeChoices?.scalarTypes ?? field.options ??
        (field.type === 'boolean' ? [true, false] : [field.type === 'string' ? '' : field.type === 'array' ? [] :
            ['object', 'schema'].includes(field.type) ? {} : ['number', 'integer'].includes(field.type) ? 0 : null]);
}

function keyInsertion(doc: SourceDocument, container: any, caret: number, key: string, value: any): string | undefined {
    const entries = [...container.children.values()] as any[];
    if (entries.some(n => caret >= (n.keyRange?.[0] ?? n.range[0]) && caret <= n.range[1]))
        return;
    if (container.flow || doc.format === 'json') {
        const previous = entries.filter(n => n.range[1] < caret).at(-1), next = entries.find(n => (n.keyRange?.[0] ?? n.range[0]) > caret);
        const from = previous?.range[1] ?? container.range[0] + 1, to = next?.keyRange?.[0] ?? next?.range[0] ?? container.range[1] - 1;
        if (caret < from || caret > to)
            return;
        const before = doc.text.slice(from, caret), after = doc.text.slice(caret, to);
        if (!/^[\s,]*$/.test(before + after) || (before + after).replace(/\s/g, '').length > (previous && next ? 1 : 0))
            return;
        return (previous && !before.includes(',') ? ', ' : '') + JSON.stringify(key) + ': ' + JSON.stringify(value) + (next && !after.includes(',') ? ', ' : '');
    }
    const start = doc.lineStart(caret), end = doc.text.indexOf('\n', caret), lineEnd = end < 0 ? doc.text.length : end;
    const before = doc.text.slice(start, caret), after = doc.text.slice(caret, lineEnd);
    if (!/^ *$/.test(before) || !/^\s*$/.test(after))
        return;
    const indent = doc.indent(entries[0]?.keyRange?.[0] ?? container.range[0]);
    if (before.length !== indent)
        return;
    return doc.emit(key) + ': ' + JSON.stringify(value);
}
export function semanticSearch(input: any) {
    if (typeof input.query !== 'string' || input.query.length > 4096)
        throw new SourceError('limit.search.query', 'Choose a bounded semantic query');
    const category = input.category ?? 'all';
    if (!['all','operations','components','definitions','usages'].includes(category))
        throw new SourceError('search.category', 'Choose an established semantic search category');
    const captured = createGraph(input,'ordinary'), { docs, graph } = captured, query = input.query.toLocaleLowerCase('en-US'), matches: any[] = [];
    const projection = analyse(input,captured);
    const bounded = (value: string) => value.length <= 240 ? value : value.slice(0, /[\uD800-\uDBFF]/.test(value[239]) ? 239 : 240) + '…';
    const add = (location: any, label: string, search: string[], kind: string, occurrence?: string, extra: any = {}) => {
        if (![label, location.pointer, location.resource, ...search].some(v => v.toLocaleLowerCase('en-US').includes(query))) return;
        if (matches.length >= 20000) throw new SourceError('limit.search.matches', 'Refine the semantic query');
        matches.push({...location, ...extra, label: bounded(label), kind, ...(occurrence ? {occurrence} : {}), semanticId: JSON.stringify([input.root, location.resource, location.pointer, occurrence ?? location.pointer, kind,extra.objectKind??extra.sourceKind??null])});
    };
    if (category === 'all' || category === 'operations') for (const op of projection.operations) {
        const label = [op.customMethod ? op.method : op.method.toUpperCase(), op.path, op.value?.operationId, op.value?.summary].filter(Boolean).join(' · ');
        add(located(input, docs.get(op.resource)!, op.pointer), label, (Array.isArray(op.value?.tags) ? op.value.tags : []).filter((t: any) => typeof t === 'string'), 'operation', op.occurrence, {role: op.role});
    }
    const targets = new Set(graph.references.filter(r => r.resolution === 'resolved').map(r => JSON.stringify([r.targetResource,r.targetPointer,r.kind])));
    for (const scope of graph.interpretedScopes()) {
        const component = /^(?:\/components\/([^/]+)|\/(definitions|parameters|responses|securityDefinitions))\/([^/]+)$/.exec(scope.pointer);
        const definition = targets.has(JSON.stringify([scope.resource,scope.pointer,scope.kind]));
        if ((!component || !['all','components'].includes(category)) && (!definition || !['all','definitions'].includes(category)))
            continue;
        const label = segments(scope.pointer).at(-1) ?? scope.base;
        add(located(input, docs.get(scope.resource)!, scope.pointer), label, [], component ? 'component' : 'definition', undefined, {objectKind: scope.kind, base: scope.base});
    }
    if (category === 'usages') for (const ref of graph.references) {
        const targetLabel = ref.targetPointer ? segments(ref.targetPointer).at(-1) ?? '' : '';
        add(located(input, docs.get(ref.resource)!, ref.pointer + '/' + escape(ref.keyword), {range: refLocation(docs.get(ref.resource)!, ref)}), `${ref.connection ?? ref.keyword} · ${targetLabel || ref.pointer}`, [targetLabel], 'usage', undefined, {sourceKind:graph.referenceOwner(ref)?.kind,resolution: ref.resolution, dynamic: ref.dynamic, ...(ref.resolution === 'resolved' ? {target: located(input,docs.get(ref.targetResource!)!,ref.targetPointer!,{kind:ref.kind})} : {})});
    }
    return { version: 1, producer:'busyapi-semantic-search',producerVersion:'2',snapshot: input.snapshot, root: input.root, complete: ![...docs.values()].some(d=>d.issues.length) && !graph.issues.length && graph.references.every(r=>r.resolution === 'resolved'), matches };
}
