import { compare, decimal } from './exact_numbers';
import type { GraphScope, ReferenceGraph } from './reference_graph';
import type { MigrationIssue } from './migration_schema';
import type { MigrationArrayBounds } from './migration_schema_arrays';
import { uniformTupleTail } from './migration_tuple_uniform_tail';
import { MigrationSchemaProofs, migrationExactValueIdentity } from './migration_schema_proofs';
import { sourceValueIdentity } from './source_plan';
import { schemaResourceContextIdentity } from './reference_graph';
import { constantSchemaAssertion } from './schema_constant_assertions';
import { SourceDocument } from './document';
import { capturedMigrationOccurrence, migrationValueOccurrence, type MigrationOutputOccurrence, type MigrationSchemaProjection } from './migration_occurrences';
import { RawJsonValue } from './document';

type TupleField=Readonly<{source:Readonly<{resource:string;pointer:string}>;raw:string}>;
type UniformTuple=Readonly<{selected:GraphScope|undefined;applications:readonly GraphScope[];aliases:readonly GraphScope[]}>;
export type MigrationTupleTailFactor=Readonly<{
    scope:GraphScope;conjunct?:GraphScope;fields?:readonly string[];
    /** The residual additionalProperties still excludes these authored names. */
    properties?:readonly string[];
}>;
export type MigrationTuple=Readonly<{
    context:ReferenceGraph;scope:GraphScope;target:string;keyword:'items'|'prefixItems';prefixes:readonly GraphScope[];
    tail:Readonly<{kind:'open'|'closed'|'schema';scope?:GraphScope}>;
    minimum?:TupleField;maximum?:TupleField;provedMaximum?:number;
    uniform?:UniformTuple;tailApplication?:'finite'|'uniform'|'factored';factors?:readonly MigrationTupleTailFactor[];
}>;

/** Qualify positional applications in their captured interpretation. These
 * facts have no output coordinates: a final occurrence chooses membership
 * and spelling after the assertion and annotation obligations are proved. */
export function migrationSchemaTuple(graph:ReferenceGraph,scope:GraphScope,target:string,bounds:MigrationArrayBounds,
    issue:MigrationIssue,tailOrigin=scope.pointer+'/items'):MigrationTuple|undefined {
    const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
    if(graph.referenceObject(value,scope))return;
    const keyword=Array.isArray(value?.prefixItems)?'prefixItems':scope.family==='2.0'&&Array.isArray(value?.items)?'items':undefined;
    if(!keyword||keyword==='items'&&target==='2.0')return;
    const prefixes:GraphScope[]=[];
    for(let index=0;index<value[keyword].length;index++){
        const child=graph.scopeAs(scope.resource,scope.pointer+'/'+keyword+'/'+index,'schema');
        if(!child){issue({...scope,pointer:scope.pointer+'/'+keyword+'/'+index},'migration.schema.tuple',
            'A positional Schema has no captured interpretation','source-incomplete');return;}
        prefixes.push(child);
    }
    // Swagger's positional items has an unconstrained tail. additionalItems
    // is outside its supported vocabulary, not a second interpreted tail.
    const tail=keyword==='items'?undefined:graph.scopeAs(scope.resource,tailOrigin,'schema');
    const closed=tail!==undefined&&constantSchemaAssertion(graph,tail)===false;
    const tailValue=tail?graph.docs.get(tail.resource)!.dataNode(tail.pointer)?.value:undefined;
    const constrained=tailValue!==undefined&&typeof tailValue!=='boolean';
    const maximum=target==='3.0'||target==='2.0'?bounds.maximum(scope):undefined;
    const uniform=target==='3.0'||target==='2.0'&&constrained?
        homogeneousTupleProof(graph,prefixes,tail,closed,maximum):undefined;
    let tailApplication:MigrationTuple['tailApplication'],factors:readonly MigrationTupleTailFactor[]|undefined;
    if(target==='3.0'&&!uniform){tupleFailure(graph,scope,keyword,issue);return;}
    if(target==='2.0'&&constrained&&!uniform){
        if(maximum!==undefined)tailApplication='finite';
        else if(uniformTupleTail(graph,tail!,prefixes))tailApplication='uniform';
        else if((factors=tupleTailFactors(graph,prefixes,tail!)))tailApplication='factored';
        else {tupleFailure(graph,scope,keyword,issue,tailOrigin);return;}
    }
    const field=(name:string):TupleField|undefined=>{
        const source=Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+name});
        return doc.dataNode(source.pointer)?Object.freeze({source,raw:doc.dataJson(source.pointer)}):undefined;
    };
    return Object.freeze({context:graph,scope,target,keyword,prefixes:Object.freeze(prefixes),
        tail:Object.freeze({kind:closed?'closed':tailValue!==undefined&&tailValue!==true?'schema':'open',...(tail?{scope:tail}:{})}),
        minimum:field('minItems'),maximum:field('maxItems'),provedMaximum:maximum,
        ...(uniform?{uniform}:{}),...(tailApplication?{tailApplication}:{}),...(factors?{factors}:{})});
}

function tupleFailure(graph:ReferenceGraph,scope:GraphScope,keyword:string,issue:MigrationIssue,tail?:string):void {
    const limitation=simpleUnboundedTuple(graph,scope,keyword);
    issue({...scope,pointer:tail??scope.pointer+'/'+keyword},tail?'migration.schema.tuple-tail':'migration.schema.tuple',
        tail?(limitation?
            'Swagger 2.0 has no constrained additionalItems; this unbounded tail accepts different item types from its positional prefix':
            'The bounded finite-domain, homogeneous, implication and common-conjunct proofs did not establish a faithful Swagger mapping; this is not a proof of target impossibility'):
            (limitation?'OpenAPI 3.0 uniform items and finite whole-array literals cannot express this unbounded order-sensitive type tuple':
            'OpenAPI 3.0 has no positional items keyword; uniformity or a finite literal representation has not been established for these reachable positions'),
        limitation?'target-representation':tail?'implementation':'unavailable-proof');
}

/** Preserve annotated finite positional applications at neutral array owners.
 * Membership has already been exhaustively checked by FiniteMigrationDomain's
 * caller. An exact value guard retains the original schema reference only
 * where it applied. If one value needs different annotated owners at different
 * indices, uniform items has no established annotation inverse. */
export function finiteTupleItemApplications(graph:ReferenceGraph,scope:GraphScope,accepted:readonly string[]):
    readonly Readonly<{schema:GraphScope;values:readonly string[]}>[]|undefined {
    const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(!Array.isArray(value?.prefixItems))return;
    const proofs=new MigrationSchemaProofs(graph),applications=new Map<string,string>();
    const branches=new Map<string,{schema:GraphScope;values:Map<string,string>}>();let work=0,bytes=0;
    for(const text of accepted){
        const doc=new SourceDocument(text,'finite-tuple-items',true,'json');if(doc.dataNode('')?.kind!=='array')return;
        for(const [index,node]of [...doc.dataNode('')!.children.values()].entries()){
            if(++work>50000)return;
            const child=graph.scopeAs(scope.resource,scope.pointer+(index<value.prefixItems.length?'/prefixItems/'+index:'/items'),'schema');
            if(!child)return;
            const id=JSON.stringify([child.resource,child.pointer]),exact=migrationExactValueIdentity(doc,node.pointer);
            const application=proofs.annotationFree(child,true)?'':id,previous=applications.get(exact);
            if(previous!==undefined&&previous!==application)return;
            applications.set(exact,application);
            const branch=branches.get(id)??{schema:child,values:new Map<string,string>()};
            if(!branch.values.has(exact)){const literal=doc.dataJson(node.pointer);bytes+=literal.length;if(bytes>8*1024*1024)return;branch.values.set(exact,literal);}
            branches.set(id,branch);if(branches.size>2048)return;
        }
    }
    return [...branches.values()].map(({schema,values})=>({schema,values:[...values.values()]}));
}

/** A positive language-shape proof, independent of a failed bound search.
 * With only type/positional fields, different position types admit arbitrary
 * lengths and order-sensitive arrays. Restricted uniform items, counts and a
 * finite set of whole-array literals cannot describe that language. Swagger
 * additionally has positional items, but no constrained additionalItems. */
function simpleUnboundedTuple(graph:ReferenceGraph,scope:GraphScope,keyword:string):boolean {
    const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(!value||Object.keys(value).some(field=>!['type',keyword,...(keyword==='prefixItems'?['items']:[])].includes(field)))return false;
    if(value.type!==undefined&&value.type!=='array')return false;
    const type=(schema:unknown):string|undefined=>{
        if(schema===true||schema&&typeof schema==='object'&&!Array.isArray(schema)&&!Object.keys(schema).length)return '*';
        if(!schema||typeof schema!=='object'||Array.isArray(schema))return;
        const value=schema as Record<string,unknown>,name=value.type as string;
        if(Object.keys(value).length!==1){
            // One-sided numeric bounds leave infinitely many witnesses of
            // the declared type. Do not infer satisfiability for arbitrary
            // constraints, competing bounds, enums or patterns.
            if(!['number','integer'].includes(name)||
                ![['type','minimum','exclusiveMinimum'],['type','maximum','exclusiveMaximum']]
                    .some(fields=>Object.keys(value).every(field=>fields.includes(field))))return;
        }
        return ['null','boolean','object','array','number','integer','string'].includes(name)?name:undefined;
    };
    const proofs=new MigrationSchemaProofs(graph);
    const selectedType=(pointer:string):string|undefined=>{
        let current=graph.scopeAs(scope.resource,pointer,'schema');const seen=new Set<string>();
        while(current){
            const id=JSON.stringify([current.resource,current.pointer]);if(seen.has(id)||seen.size>=128)return;
            seen.add(id);const body=graph.docs.get(current.resource)!.dataNode(current.pointer)?.value;
            if(body&&typeof body==='object'&&Object.keys(body).length===1&&typeof body.$ref==='string')current=proofs.fixed(current,'$ref');
            else return type(body);
        }
    };
    const positions=value[keyword].map((_:unknown,index:number)=>selectedType(scope.pointer+'/'+keyword+'/'+index));
    const tail=keyword==='items'||!Object.hasOwn(value,'items')?'*':selectedType(scope.pointer+'/items');
    return tail!==undefined&&positions.every(type=>type!==undefined)&&positions.some(type=>type!==tail);
}

/** Factor an already-applied tail conjunct out of each prefix. The tail then
 * applies once uniformly, retaining its metadata once at each item location.
 * Independent prefix targets keep their full neutral schema. */
function tupleTailFactors(graph:ReferenceGraph,prefixes:readonly GraphScope[],tail:GraphScope):readonly MigrationTupleTailFactor[]|undefined {
    const proofs=new MigrationSchemaProofs(graph);
    const resolve=(initial:GraphScope):GraphScope|undefined=>{
        let current=initial;const seen=new Set<string>();
        while(true){
            const id=JSON.stringify([current.resource,current.pointer]);if(seen.has(id)||seen.size>=128)return;
            seen.add(id);
            const value=graph.docs.get(current.resource)!.dataNode(current.pointer)?.value;
            if(!value||typeof value!=='object'||Object.keys(value).length!==1||typeof value.$ref!=='string')return current;
            const next=proofs.fixed(current,'$ref');if(!next)return;current=next;
        }
    };
    const selected=resolve(tail);if(!selected||proofs.sameInstanceDiscriminator(selected))return;
    const factors:MigrationTupleTailFactor[]=[];
    for(const prefix of prefixes){
        const value=graph.docs.get(prefix.resource)!.dataNode(prefix.pointer)?.value;
        if(proofs.sameInstanceDiscriminator(prefix))return;
        let factor:GraphScope|undefined;
        for(let index=0;index<(value?.allOf?.length??0);index++){
            const child=graph.scopeAs(prefix.resource,prefix.pointer+'/allOf/'+index,'schema');
            const reached=child&&resolve(child);
            if(reached&&reached.resource===selected.resource&&reached.pointer===selected.pointer){factor=child;break;}
        }
        if(factor){
            factors.push(Object.freeze({scope:prefix,conjunct:factor}));continue;
        }
        const tailValue=graph.docs.get(selected.resource)!.dataNode(selected.pointer)?.value,fields=Object.keys(tailValue??{});
        if(proofs.contextualDiscriminator(selected)||proofs.contextualDiscriminator(prefix))return;
        if(!value||typeof value!=='object'||!fields.length||fields.some(field=>['$id','$schema','$anchor','$dynamicAnchor','$ref','$dynamicRef','discriminator'].includes(field))||
            schemaResourceContextIdentity(prefix)!==schemaResourceContextIdentity(selected))return;
        for(const field of fields){
            const escaped=field.replace(/~/g,'~0').replace(/\//g,'~1'),original=prefix.pointer+'/'+escaped;
            if(!Object.hasOwn(value,field)||sourceValueIdentity(graph.docs.get(prefix.resource)!,original)!==
                sourceValueIdentity(graph.docs.get(selected.resource)!,selected.pointer+'/'+escaped))return;
        }
        // Equal fields are a common conjunct only when their sibling-dependent
        // applicability is unchanged. An if without its then, or items without
        // its prefix, is not the assertion originally captured here.
        const coupled=[['if','then','else'],['prefixItems','items'],['contains','minContains','maxContains']];
        if(coupled.some(group=>group.some(name=>Object.hasOwn(tailValue,name))&&
            group.some(name=>Object.hasOwn(value,name)!==Object.hasOwn(tailValue,name))))return;
        if(Object.hasOwn(tailValue,'additionalProperties')&&['properties','patternProperties'].some(name=>
            Object.hasOwn(value,name)!==Object.hasOwn(tailValue,name)))return;
        if(Object.hasOwn(value,'additionalProperties')&&!Object.hasOwn(tailValue,'additionalProperties')&&Object.hasOwn(tailValue,'patternProperties'))return;
        // Evaluated coverage is local to its original application. A common
        // field subset alone cannot prove a split of that coverage context.
        if(['unevaluatedProperties','unevaluatedItems'].some(name=>Object.hasOwn(value,name))&&
            Object.keys(value).some(name=>!Object.hasOwn(tailValue,name)))return;
        const properties=Object.hasOwn(value,'additionalProperties')&&!Object.hasOwn(tailValue,'additionalProperties')&&
            Object.hasOwn(tailValue,'properties')?Object.freeze(Object.keys(tailValue.properties)):undefined;
        factors.push(Object.freeze({scope:prefix,fields:Object.freeze(fields),...(properties?.length?{properties}:{})}));
    }
    return Object.freeze(factors);
}

/** A restricted uniform items schema is faithful when every reachable
 * position has the same assertions and annotations. A closed tail remains a
 * length bound; unreachable positions retain independent Schema occurrences. */
function homogeneousTupleProof(graph:ReferenceGraph,prefixes:readonly GraphScope[],tail:GraphScope|undefined,closed:boolean,maximum:number|undefined):
    UniformTuple|undefined {
    const count=maximum===undefined?prefixes.length:Math.min(prefixes.length,maximum);
    const tailReachable=!closed&&(maximum===undefined||maximum>prefixes.length),proofs=new MigrationSchemaProofs(graph);
    const schemas=prefixes.slice(0,count),selected=schemas[0]??(tailReachable?tail:undefined);
    const bareAlias=(scope:GraphScope)=>{
        const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        if(!value||typeof value!=='object'||Object.keys(value).length!==1)return;
        const keyword=['$ref','$dynamicRef'].find(field=>typeof value[field]==='string');return keyword?proofs.fixed(scope,keyword):undefined;
    };
    const equivalent=(a:GraphScope,b:GraphScope)=>{
        const left=graph.docs.get(a.resource)!,right=graph.docs.get(b.resource)!;
        const x=bareAlias(a),y=bareAlias(b),sameAlias=x&&y&&x.resource===y.resource&&x.pointer===y.pointer;
        return schemaResourceContextIdentity(a)===schemaResourceContextIdentity(b)&&
            sourceValueIdentity(left,a.pointer)===sourceValueIdentity(right,b.pointer)&&
            (sameAlias||!proofs.contextualDiscriminator(a)&&!proofs.contextualDiscriminator(b))||
            proofs.annotationFree(a)&&proofs.annotationFree(b)&&proofs.implies(a,b)&&proofs.implies(b,a);
    };
    if(selected&&(!schemas.every(schema=>equivalent(schema,selected))||tailReachable&&
        (tail?!equivalent(tail,selected):!proofs.annotationFree(selected)||constantSchemaAssertion(graph,selected)!==true)))return;
    const fixed=selected&&bareAlias(selected);
    const aliases=selected&&fixed?[...schemas,...(tailReachable&&tail?[tail]:[])].filter(schema=>{
        if(schema===selected||schemaResourceContextIdentity(schema)!==schemaResourceContextIdentity(selected)||
            sourceValueIdentity(graph.docs.get(schema.resource)!,schema.pointer)!==sourceValueIdentity(graph.docs.get(selected.resource)!,selected.pointer))return false;
        const target=bareAlias(schema);return target?.resource===fixed.resource&&target.pointer===fixed.pointer;
    }):[];
    return Object.freeze({selected,applications:Object.freeze([...schemas,...(tailReachable&&tail?[tail]:[])]),aliases:Object.freeze(aliases)});
}

/** Qualify the captured composition before either selector acquires output
 * membership. The containing tail never changes an independent prefix entry. */
function composedUnevaluatedTuple(graph:ReferenceGraph,scope:GraphScope,target:string,bounds:MigrationArrayBounds){
    if(target!=='3.0')return;
    const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(!Array.isArray(value?.allOf)||!Object.hasOwn(value,'unevaluatedItems')||
        ['items','prefixItems','contains','$ref','$dynamicRef','anyOf','oneOf','if'].some(field=>Object.hasOwn(value,field)))return;
    const proofs=new MigrationSchemaProofs(graph);let selected:GraphScope|undefined;
    for(let index=0;index<value.allOf.length;index++){
        const at=graph.scopeAs(scope.resource,scope.pointer+'/allOf/'+index,'schema');if(!at)return;
        const child=graph.docs.get(at.resource)!.dataNode(at.pointer)?.value;
        if(Array.isArray(child?.prefixItems)&&Object.keys(child).length===1){
            if(selected)return;
            selected=at;
        }else if(!proofs.annotationFree(at))return;
    }
    if(!selected)return;
    const child=graph.docs.get(selected.resource)!.dataNode(selected.pointer)!.value;
    const prefixes=child.prefixItems.map((_:unknown,index:number)=>graph.scopeAs(selected!.resource,selected!.pointer+'/prefixItems/'+index,'schema'));
    const tail=graph.scopeAs(scope.resource,scope.pointer+'/unevaluatedItems','schema');
    const maximum=bounds.maximum(scope),closed=tail&&constantSchemaAssertion(graph,tail)===false;
    if(!tail||prefixes.some(scope=>!scope))return;
    const uniform=homogeneousTupleProof(graph,prefixes,tail,!!closed,maximum);if(!uniform)return;
    return Object.freeze({selected,prefixes,tail,maximum,closed:!!closed,uniform});
}

/** One final uniform item application replaces the equivalent original
 * prefix/tail applications. The selected conjunct is an explicit partial
 * occurrence; ordinary references still request its complete interpretation. */
export function migrationComposedUnevaluatedTupleOutput(graph:ReferenceGraph,scope:GraphScope,target:string,bounds:MigrationArrayBounds,
    schema:(scope:GraphScope,projection?:MigrationSchemaProjection)=>MigrationOutputOccurrence):Readonly<{
        fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
        conjunctions:readonly never[];preserved:readonly GraphScope[];
        uniform:UniformTuple;
        replacement:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
            proof:Readonly<{kind:'composed-unevaluated-tuple';result:NonNullable<ReturnType<typeof composedUnevaluatedTuple>>}>}>;
    }>|undefined {
    const plan=composedUnevaluatedTuple(graph,scope,target,bounds);if(!plan)return;
    const document=graph.docs.get(scope.resource)!,fields=new Map<string,MigrationOutputOccurrence>();
    fields.set('items',plan.uniform.selected?schema(plan.uniform.selected):{kind:'mapping',fields:new Map()});
    fields.set('allOf',{
        ...capturedMigrationOccurrence(document,scope.pointer+'/allOf',{context:graph,scope}) as Extract<MigrationOutputOccurrence,{kind:'captured'}>,
        members:[...document.dataNode(scope.pointer+'/allOf')!.children.values()].map(child=>{
            const member=graph.scopeAs(scope.resource,child.pointer,'schema')!;
            return schema(member,member===plan.selected?{
                identity:JSON.stringify(['composed-unevaluated-tuple',graph.root,scope.resource,scope.pointer]),omitted:['prefixItems'],
            }:undefined);
        }),
    });
    const upper=plan.closed?Math.min(plan.maximum??Infinity,plan.prefixes.length):plan.maximum;
    const existing=document.dataNode(scope.pointer+'/maxItems');
    if(upper!==undefined&&(!existing||compare(decimal(document.dataJson(existing.pointer)),decimal(String(upper)))>0))
        fields.set('maxItems',migrationValueOccurrence(new RawJsonValue(String(upper))));
    return Object.freeze({fields,omitted:new Set(['unevaluatedItems']),conjunctions:Object.freeze([] as const),
        preserved:Object.freeze([...plan.prefixes,plan.tail]),uniform:plan.uniform,
        replacement:Object.freeze({context:graph,application:scope,scope:plan.selected,
            proof:Object.freeze({kind:'composed-unevaluated-tuple',result:plan})})});
}
