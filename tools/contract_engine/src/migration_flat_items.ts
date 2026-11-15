import {escape,SourceError,valueType,SourceDocument,RawJsonValue} from './document';
import {capturedMigrationOccurrence,migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';
import {compare,decimal,multiple} from './exact_numbers';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import type {SourceLocation,SourcePlan} from './source_plan';
import {MigrationSchemaProofs,migrationExactValueIdentity} from './migration_schema_proofs';
import {MigrationArrayBounds} from './migration_schema_arrays';
import {constantSchemaAssertion} from './schema_constant_assertions';

export type MigrationFlatValue=Readonly<{source:SourceLocation}>|Readonly<{raw:string}>;
export type MigrationFlatPlan<Value=MigrationFlatValue>=Readonly<{type:string;fields:ReadonlyMap<string,Value>;items?:MigrationFlatPlan<Value>}>;
const fields=new Set(['type','format','items','collectionFormat','default','maximum','exclusiveMaximum','minimum','exclusiveMinimum',
    'maxLength','minLength','pattern','maxItems','minItems','uniqueItems','enum','multipleOf']);
const types=new Set(['string','number','integer','boolean','array']);
const key=(at:SourceLocation)=>JSON.stringify([at.resource,at.pointer]);

/** Capture only schema paths that will become concrete Swagger declarations.
 * Fixed aliases and same-instance conjunctions keep their captured ownership;
 * value-schema traversal is restricted to array item applications. */
export function flatSchemaScopes(graph:ReferenceGraph):ReadonlySet<string>{
    const pending:GraphScope[]=[],seen=new Set<string>(),proofs=new MigrationSchemaProofs(graph);
    for(const owner of graph.entryScopes())if(owner.kind==='header'||owner.kind==='parameter'){
        const value=graph.docs.get(owner.resource)!.dataNode(owner.pointer)?.value;
        if(owner.kind==='parameter'&&value?.in==='body')continue;
        const schema=graph.scopeAs(owner.resource,owner.pointer+'/schema','schema');if(schema)pending.push(schema);
    }
    while(pending.length){
        const scope=pending.pop()!,id=key(scope);if(seen.has(id))continue;
        if(seen.size>=50000)throw new SourceError('limit.migration.flat-items','Flat item use capture exceeds 50000 schema states');
        seen.add(id);const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        for(const field of ['$ref','$dynamicRef']){const target=proofs.fixed(scope,field);if(target)pending.push(target);}
        if(graph.referenceObject(value,scope))continue;
        for(const field of ['allOf','anyOf','oneOf','not','if','then','else','dependentSchemas','items','prefixItems']){
            const node=graph.docs.get(scope.resource)!.dataNode(scope.pointer+'/'+field);if(!node)continue;
            for(const pointer of node.kind==='array'||field==='dependentSchemas'?[...node.children.keys()].map(index=>node.pointer+'/'+escape(index)):[node.pointer]){
                const child=graph.scopeAs(scope.resource,pointer,'schema');if(child)pending.push(child);
            }
        }
    }
    return seen;
}

/** Exact data operands shared by flat consolidation and native-field
 * collision checks. This reads intended literal membership, not Schema text. */
function literalName(name:string,occurrence:Extract<MigrationOutputOccurrence,{kind:'captured'}>):string {
    const selected=occurrence.names?.get(name)??name;
    if(typeof selected!=='string')throw new SourceError('migration.flat-items.literal','A native address key is not a concrete literal field');
    return selected;
}
export function migrationFlatValueJson(at:MigrationOutputOccurrence):string {
    if(at.kind==='value')return at.value instanceof RawJsonValue?at.value.text:JSON.stringify(at.value);
    if(at.kind==='array')return '['+at.members.map(migrationFlatValueJson).join(',')+']';
    if(at.kind==='mapping')return '{'+[...at.fields].map(([name,child])=>JSON.stringify(name)+':'+migrationFlatValueJson(child)).join(',')+'}';
    if(at.kind!=='captured')throw new SourceError('migration.flat-items.literal','A concrete field needs a captured or exact literal value');
    if(!at.fields?.size&&!at.names?.size&&!at.omitted?.size&&!at.members)return at.document.dataJson(at.pointer);
    if(at.members)return '['+at.members.map(migrationFlatValueJson).join(',')+']';
    const node=at.document.dataNode(at.pointer)!,members=new Map<string,MigrationOutputOccurrence>();
    for(const [name,child]of node.children)if(!at.omitted?.has(name))members.set(name,
        at.fields?.get(name)??capturedMigrationOccurrence(at.document,child.pointer,{context:at.context,scope:at.scope}));
    for(const [name,child]of at.fields??[])if(!at.omitted?.has(name))members.set(name,child);
    return node.kind==='array'?'['+[...members.values()].map(migrationFlatValueJson).join(',')+']':
        '{'+[...members].map(([name,child])=>JSON.stringify(literalName(name,at))+':'+migrationFlatValueJson(child)).join(',')+'}';
}

/** Concrete Swagger fields are consolidated from the existing intended output
 * tree. Only literal operands are decoded; generated Schema text is never an
 * input. The two callers differ solely in how an old captured $ref is resolved.
 */
function flatOccurrence(graph:ReferenceGraph,originalScopes:readonly GraphScope[],inputs:readonly MigrationOutputOccurrence[],issue:MigrationIssue,
    fixed:(parent:MigrationOutputOccurrence,field:MigrationOutputOccurrence)=>MigrationOutputOccurrence|undefined,
    originals:(value:MigrationOutputOccurrence)=>readonly Readonly<{context:ReferenceGraph;scope:GraphScope}>[],omitExamples=false,
    identityOf:(value:MigrationOutputOccurrence)=>unknown=value=>value):MigrationFlatPlan<MigrationOutputOccurrence>|undefined {
    type Value=MigrationOutputOccurrence;
    type Atom=Readonly<{value:Value;exclusive?:Value}>;
    type Plan=MigrationFlatPlan<Value>;
    let work=0;
    const input=inputs[0]??migrationValueOccurrence({});
    const maps=new Map<Value,ReadonlyMap<string,Value>>(),arrays=new Map<Value,readonly Value[]>(),literals=new Map<Value,Readonly<{document:SourceDocument;pointer:string}>>();
    const value=(data:unknown):Value=>migrationValueOccurrence(data);
    const exact=(text:string):Value=>value(new RawJsonValue(text));
    const location=(at:Value):SourceLocation=>{
        const origin=at.origin??at.origins?.[0];
        return origin?{resource:origin.document.id,pointer:origin.pointer}:at.kind==='captured'?{resource:at.document.id,pointer:at.pointer}:
            originalScopes[0]??{resource:graph.root,pointer:''};
    };
    const fail=(at:Value,code:string,message:string,reason:'implementation'|'target-representation'|'source-incomplete'='implementation'):never=>{
        issue(location(at),code,message,reason);throw new FlatRefusal();
    };
    const raw=migrationFlatValueJson;
    const literal=(at:Value)=>{
        const known=literals.get(at);if(known)return known;
        // This is exact VALUE proof, never a generated Schema interpretation.
        const selected=at.kind==='captured'&&!at.fields?.size&&!at.names?.size&&!at.omitted?.size&&!at.members?
            {document:at.document,pointer:at.pointer}:{document:new SourceDocument(raw(at),'file:///busyapi-flat-literal.json',true,'json'),pointer:''};
        literals.set(at,selected);return selected;
    };
    const kind=(at:Value):string=>{
        if(at.kind==='mapping'||at.kind==='reference')return 'object';if(at.kind==='array')return 'array';
        if(at.kind==='captured')return valueType(at.document.dataNode(at.pointer)!);
        if(at.kind==='value'&&!(at.value instanceof RawJsonValue))return valueType({value:at.value});
        const selected=literal(at);return valueType(selected.document.dataNode(selected.pointer)!);
    };
    const scalar=(at:Value|undefined):unknown=>{
        if(!at)return;
        if(at.kind==='value'&&!(at.value instanceof RawJsonValue))return at.value;
        if(at.kind==='captured'&&!at.fields?.size&&!at.names?.size&&!at.omitted?.size&&!at.members)return at.document.dataNode(at.pointer)?.value;
        const selected=literal(at);return selected.document.dataNode(selected.pointer)?.value;
    };
    const fieldsOf=(at:Value):ReadonlyMap<string,Value>=>{
        const known=maps.get(at);if(known)return known;
        const selected=new Map<string,Value>();maps.set(at,selected);
        if(at.kind==='mapping')for(const [name,child]of at.fields)selected.set(name,child);
        else if(at.kind==='captured'){
            const node=at.document.dataNode(at.pointer);
            if(node?.kind!=='object')return fail(at,'migration.flat-items.shape','A concrete Items Object needs an established primitive or array schema');
            for(const [name,child]of node.children)if(!at.omitted?.has(name))selected.set(literalName(name,at),
                at.fields?.get(name)??capturedMigrationOccurrence(at.document,child.pointer,{context:at.context,scope:at.scope}));
            for(const [name,child]of at.fields??[])if(!node.children.has(name)&&!at.omitted?.has(name))selected.set(literalName(name,at),child);
        }else if(at.kind==='value'&&at.value!==null&&typeof at.value==='object'&&!Array.isArray(at.value)&&!(at.value instanceof RawJsonValue)){
            for(const [name,child]of Object.entries(at.value))selected.set(name,value(child));
        }else return fail(at,'migration.flat-items.shape','A concrete Items Object needs an established primitive or array schema');
        return selected;
    };
    const members=(at:Value):readonly Value[]=>{
        const known=arrays.get(at);if(known)return known;
        let selected:readonly Value[];
        if(at.kind==='array')selected=at.members;
        else if(at.kind==='captured'&&at.members)selected=at.members;
        else if(at.kind==='captured'&&at.document.dataNode(at.pointer)?.kind==='array')
            selected=[...at.document.dataNode(at.pointer)!.children.values()].map(child=>capturedMigrationOccurrence(at.document,child.pointer,{context:at.context,scope:at.scope}));
        else if(at.kind==='value'&&Array.isArray(at.value))selected=at.value.map(value);
        else{
            const source=literal(at),node=source.document.dataNode(source.pointer)!;
            if(node.kind!=='array')return fail(at,'migration.flat-items.shape','An exact enum or application array needs member values');
            selected=[...node.children.values()].map(child=>exact(source.document.dataJson(child.pointer)));
        }
        arrays.set(at,selected);return selected;
    };
    const identity=(at:Value)=>{const source=literal(at);return migrationExactValueIdentity(source.document,source.pointer);};
    const copy=(at:Value):Value=>{
        if(at.kind==='array')return {...at,members:at.members.map(copy)};
        if(at.kind==='mapping')return {...at,fields:new Map([...at.fields].map(([name,child])=>[name,copy(child)]))};
        if(at.kind==='captured')return {...at,...(at.members?{members:at.members.map(copy)}:{}),...(at.fields?{fields:new Map([...at.fields].map(([name,child])=>[name,copy(child)]))}:{})};
        return {...at};
    };
    const impossible=():Plan=>({type:'string',fields:new Map([['type',value('string')],['minLength',value(1)],['maxLength',value(0)]])});
    const build=(inputs:readonly Value[],root:boolean,active:ReadonlySet<unknown>=new Set(),inferred:readonly Value[]=[],captured:readonly GraphScope[]=[]):Plan=>{
        const evidence=inputs[0]??inferred[0]??input;
        if(active.size>=128)fail(evidence,'migration.flat-items.depth','The concrete item proof exceeded 128 nested array levels');
        const original=new Map(captured.map(scope=>[scope,{context:graph,scope}]));
        const constraints=new Map<string,Atom[]>(),itemInputs:Value[]=[],positional:Value[]=[],unsupported:{field:string;atom:Value}[]=[],walked=new Set<unknown>();
        const collect=(at:Value)=>{
            if(++work>50000)fail(at,'migration.flat-items.work','The concrete item proof exceeded 50000 captured states');
            const id=identityOf(at);
            if(active.has(id))fail(at,'migration.flat-items.recursion','A recursive item language cannot be represented by finite concrete Swagger Items Objects','target-representation');
            if(walked.has(id))return;walked.add(id);
            for(const entry of originals(at))original.set(entry.scope,entry);
            if(at.kind==='reference'){collect(at.target);return;}
            const entries=fieldsOf(at);
            for(const [field,child]of entries){
                if(field==='$ref'){
                    const target=child.kind==='address'||child.kind==='reference'?child.target:fixed(at,child);
                    if(!target)fail(child,'migration.flat-items.reference','A concrete item requires one captured fixed reference target','source-incomplete');
                    collect(target!);
                }else if(field==='allOf')for(const branch of members(child))collect(branch);
                else if(field==='items'){if(kind(child)==='array')positional.push(child);else itemInputs.push(child);}
                else if(omitExamples&&root&&['example','examples'].includes(field)){
                    // The actual parameter override suppresses these examples.
                }else if(fields.has(field)||root&&field==='description'||field.startsWith('x-')){
                    const exclusive=field==='minimum'?'exclusiveMinimum':field==='maximum'?'exclusiveMaximum':undefined;
                    const flag=exclusive?entries.get(exclusive):undefined;
                    const atom:Atom={value:child,...(flag?{exclusive:flag}:{})};
                    constraints.set(field,[...constraints.get(field)??[],atom]);
                }else unsupported.push({field,atom:child});
            }
        };
        inputs.forEach(collect);
        if([...original.values()].some(({context,scope})=>constantSchemaAssertion(context,scope)===false||new MigrationSchemaProofs(context).domains(scope).size===0))return impossible();
        const output=new Map<string,Value>(),declared=constraints.get('type')??[];
        let type:string|undefined;
        for(const field of declared){
            const next=scalar(field.value);
            if(typeof next!=='string'||!types.has(next))fail(field.value,'migration.flat-items.type','Swagger flat item types exclude objects, null, files and type unions','target-representation');
            if(type&&type!==next){if([type,next].every(type=>type==='number'||type==='integer'))type='integer';else return impossible();}
            else type=next as string;
        }
        const enumFields=constraints.get('enum')??[];let enumeration:Value[]|undefined;
        for(const field of enumFields){const candidates=members(field.value);enumeration=enumeration?enumeration.filter(a=>candidates.some(b=>identity(a)===identity(b))):[...candidates];}
        if(enumeration?.length===0)return impossible();
        const domain=enumeration??inferred;
        if(!type&&domain.length){
            const kinds=domain.map(field=>{
                const name=kind(field);if(name!=='number')return name;
                const number=decimal(raw(field));return number.coefficient===0n||number.exponent>=0n?'integer':'number';
            });
            if(kinds.every(name=>name==='integer'||name==='number'))type=kinds.includes('number')?'number':'integer';
            else if(kinds.every(name=>name===kinds[0]))type=kinds[0];
        }
        if(!type||!types.has(type))fail(evidence,'migration.flat-items.domain','No captured concrete primitive/array domain certificate establishes this flat Swagger declaration');
        for(const {field,atom}of unsupported){
            if(['properties','required','additionalProperties','minProperties','maxProperties'].includes(field))continue;
            fail(atom,'migration.flat-items.keyword','Swagger flat '+(root?'declarations':'Items Objects')+' cannot retain the applicable '+field+' field','target-representation');
        }
        output.set('type',declared.find(field=>scalar(field.value)===type)?.value??value(type));
        for(const [field,atoms]of constraints){
            if(['type','items','enum','minimum','maximum','exclusiveMinimum','exclusiveMaximum'].includes(field))continue;
            const values=atoms.map(atom=>atom.value);
            if(/^(min|max)(Length|Items)$/.test(field))output.set(field,values.reduce((a,b)=>compare(decimal(raw(a)),decimal(raw(b)))*(field.startsWith('min')?1:-1)>=0?a:b));
            else if(field==='uniqueItems')output.set(field,values.find(value=>scalar(value)===true)??values[0]);
            else if(field==='multipleOf'){
                let selected=values[0];
                for(const next of values.slice(1)){
                    if(multiple(decimal(raw(selected)),decimal(raw(next))))continue;
                    if(multiple(decimal(raw(next)),decimal(raw(selected)))){selected=next;continue;}
                    const a=decimal(raw(selected)),b=decimal(raw(next)),exponent=a.exponent<b.exponent?a.exponent:b.exponent;
                    if(a.exponent-exponent>4096n||b.exponent-exponent>4096n)fail(next,'migration.flat-items.divisibility','Exact divisibility consolidation exceeds its exponent budget');
                    const x=a.coefficient*10n**(a.exponent-exponent),y=b.coefficient*10n**(b.exponent-exponent);
                    let c=x,d=y;while(d){const rest=c%d;c=d;d=rest;}
                    const coefficient=x/c*y;
                    if(coefficient.toString().length>4096)fail(next,'migration.flat-items.divisibility','Exact divisibility consolidation exceeds its coefficient budget');
                    selected=exact(coefficient+'e'+exponent);
                }
                output.set(field,selected);
            }else{
                if(values.length>1&&['format','default','description'].includes(field))fail(values[1],'migration.flat-items.annotations','Multiple applicable '+field+' annotations have no single flat field preserving their collection','target-representation');
                if(values.some(value=>raw(value)!==raw(values[0])))fail(values[1],'migration.flat-items.conjunction','Consolidating these '+field+' constraints requires further equivalence evidence');
                output.set(field,values[0]);
            }
        }
        for(const field of ['minimum','maximum']){
            const values=constraints.get(field)??[],exclusive=field==='minimum'?'exclusiveMinimum':'exclusiveMaximum';if(!values.length)continue;
            const selected=values.reduce((a,b)=>{const order=compare(decimal(raw(a.value)),decimal(raw(b.value)))*(field==='minimum'?1:-1);return order>0||order===0&&scalar(a.exclusive)===true?a:b;});
            output.set(field,selected.value);
            if(selected.exclusive)output.set(exclusive,selected.exclusive);
        }
        if(enumeration)output.set('enum',enumFields.length===1?enumFields[0].value:exact('['+enumeration.map(raw).join(',')+']'));
        const defaultValue=output.get('default');
        if(defaultValue){
            const actual=kind(defaultValue),number=actual==='number'?decimal(raw(defaultValue)):undefined;
            const integral=number!==undefined&&(number.coefficient===0n||number.exponent>=0n);
            if(!(actual===type||type==='integer'&&integral))fail(defaultValue,'migration.flat-items.default','Swagger flat defaults must conform to their concrete declared type','target-representation');
        }
        let items:Plan|undefined;
        if(type==='array'){
            if([...original.values()].some(({context,scope})=>new MigrationArrayBounds(context).maximum(scope)===0))output.set('maxItems',value(0));
            const children=domain.flatMap(field=>kind(field)==='array'?[...members(field)]:[]);
            if(output.has('maxItems')&&compare(decimal(raw(output.get('maxItems')!)),decimal('0'))===0||domain.length>0&&!children.length)
                items={type:'string',fields:new Map([['type',value('string')]])};
            else{
                if(positional.length&&output.has('maxItems')&&compare(decimal(raw(output.get('maxItems')!)),decimal('1'))<=0&&positional.every(field=>members(field).length>0)){
                    for(const field of positional)itemInputs.push(members(field)[0]);positional.length=0;
                }
                if(positional.length)fail(positional[0],'migration.flat-items.positional','Uniform or exhaustive finite item applicability has not been proved for these reachable positional constraints');
                const next=new Set([...active,...walked]);
                if(!itemInputs.length){
                    if(!children.length)fail(evidence,'migration.flat-items.unrestricted','Swagger Items Objects cannot admit an unrestricted object/null item domain','target-representation');
                    items=build([],false,next,children);
                }else items=build(itemInputs,false,next,children);
            }
        }
        return {type:type!,fields:new Map([...output].map(([name,field])=>[name,copy(field)])),...(items?{items}:{})};
    };
    try{return build(inputs,true,new Set(),[],input.application?[]:originalScopes);}catch(error){if(error instanceof FlatRefusal)return;throw error;}
}

/** The immutable conversion path follows actual intended reference targets. */
export function planFlatOccurrence(graph:ReferenceGraph,originalScopes:readonly GraphScope[],occurrence:MigrationOutputOccurrence,issue:MigrationIssue,
    options:Readonly<{omitExamples?:boolean}>={}):MigrationFlatPlan<MigrationOutputOccurrence>|undefined {
    return flatOccurrence(graph,originalScopes,[occurrence],issue,()=>undefined,at=>{
        if(at.application)return [];
        const sources=[...(at.kind==='captured'?[{context:at.context,scope:at.scope,pointer:at.pointer}]:[]),...at.origins??[],...(at.origin?[at.origin]:[])];
        return sources.flatMap(source=>source.context&&source.scope?.kind==='schema'&&source.pointer===source.scope.pointer?
            [{context:source.context,scope:source.scope}]:[]);
    },options.omitExamples);
}

/** Transitional material-coordinate adapter; it shares all consolidation with
 * planFlatOccurrence and disappears with the last staged caller. */
export function planFlatSchema(graph:ReferenceGraph,sources:ReadonlyMap<string,SourcePlan>,owners:MigrationSchemaOwners,
    inputs:readonly SourceLocation[],issue:MigrationIssue,captured:readonly GraphScope[]=[],omitExamples=false):MigrationFlatPlan|undefined {
    const cache=new Map<string,MigrationOutputOccurrence>();
    const capture=(at:SourceLocation):MigrationOutputOccurrence=>{
        const id=key(at),known=cache.get(id);if(known)return known;
        const occurrence=capturedMigrationOccurrence(sources.get(at.resource)!.doc,at.pointer);cache.set(id,occurrence);return occurrence;
    };
    const plan=flatOccurrence(graph,captured,inputs.map(capture),issue,(at)=>{
        if(at.kind!=='captured')return;
        const source=sources.get(at.document.id),target=source&&owners.materialReference(source,at.pointer,'2.0');return target?capture(target):undefined;
    },at=>{
        if(at.kind!=='captured')return [];
        const scope=owners.capturedSchema({resource:at.document.id,pointer:at.pointer});return scope?[{scope,context:owners.contextOf(scope)??graph}]:[];
    },omitExamples,at=>at.kind==='captured'?key({resource:at.document.id,pointer:at.pointer}):at);
    const exportFields=(plan:MigrationFlatPlan<MigrationOutputOccurrence>):MigrationFlatPlan=>({type:plan.type,fields:new Map<string,MigrationFlatValue>([...plan.fields].map(([name,field])=>{
        if(field.kind==='captured'&&!field.fields?.size&&!field.names?.size&&!field.omitted?.size&&!field.members)
            return [name,{source:{resource:field.document.id,pointer:field.pointer}}] as const;
        return [name,{raw:migrationFlatValueJson(field)}] as const;
    })),...(plan.items?{items:exportFields(plan.items)}:{})});
    return plan?exportFields(plan):undefined;
}

class FlatRefusal extends Error {}
