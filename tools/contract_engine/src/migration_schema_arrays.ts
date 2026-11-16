import { compare, decimal } from './exact_numbers';
import { RawJsonValue, SourceError } from './document';
import { projectSchemaReference } from './schema_reference_projection';
import type { GraphScope, ReferenceGraph } from './reference_graph';
import { constantSchemaAssertion } from './schema_constant_assertions';
import { migrationUnevaluatedMapping } from './migration_schema_unevaluated';
import { modernFamily } from './specification';
import { migrationReferenceOccurrence, migrationValueOccurrence, type MigrationOutputOccurrence } from './migration_occurrences';

const identity=(scope:GraphScope)=>JSON.stringify([scope.resource,scope.pointer]);
const matchesAll=(schema:unknown)=>schema===true||schema!==null&&typeof schema==='object'&&!Array.isArray(schema)&&Object.keys(schema).length===0;

/** A conservative proof of a finite upper bound on arrays accepted at this
 * schema occurrence. Ancestor constraints apply only to a non-independent
 * same-instance occurrence. Cyclic references retain finite graph identities;
 * an unavailable bound is not evidence of an unbounded language. */
export class MigrationArrayBounds {
    private readonly proved=new Map<string,number>();
    private work=0;
    constructor(private readonly graph:ReferenceGraph,private readonly limit=2048,
        private readonly canInherit:(scope:GraphScope)=>boolean=()=>false){}
    maximum(scope:GraphScope,seen=new Set<string>()):number|undefined {
        const id=identity(scope),known=this.proved.get(id);
        if(known!==undefined)return known;
        if(seen.has(id))return;
        const doc=this.graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
        if(++this.work>50000||seen.size>=128){
            const range=doc.dataNode(scope.pointer)!.range;
            throw new SourceError('limit.migration.array-bounds','Array-bound proofs exceed 50000 states or 128 reference levels',range,'unsupported',{resource:scope.resource,pointer:scope.pointer,range});
        }
        const bounds:number[]=[],path=new Set(seen).add(id);
        const retain=(bound:number|undefined)=>{if(bound!==undefined)bounds.push(bound);};
        const finish=()=>{
            const bound=bounds.length?bounds.reduce((maximum,bound)=>Math.min(maximum,bound),Infinity):undefined;
            if(bound!==undefined&&bound<=this.limit){this.proved.set(id,bound);return bound;}
        };
        if(value===false)retain(0);
        if(this.canInherit(scope))for(const parent of this.graph.schemaParentsOf(scope))if(parent.resource===scope.resource&&scope.pointer.startsWith(parent.pointer+'/')&&
            /^\/(?:allOf\/\d+|anyOf\/\d+|oneOf\/\d+|if|then|else|not)$/.test(scope.pointer.slice(parent.pointer.length)))
            retain(this.maximum(parent,path));
        if(value&&typeof value==='object'&&!Array.isArray(value)){
            const contains=this.graph.scopeAs(scope.resource,scope.pointer+'/contains','schema');
            const containsConstant=contains?constantSchemaAssertion(this.graph,contains):undefined;
            if(typeof value.type==='string'&&value.type!=='array'||Array.isArray(value.type)&&!value.type.includes('array'))retain(0);
            if(Object.hasOwn(value,'const'))retain(Array.isArray(value.const)?value.const.length:0);
            if(Array.isArray(value.enum))retain(value.enum.reduce((maximum:number,item:unknown)=>Array.isArray(item)?Math.max(maximum,item.length):maximum,0));
            for(const field of ['maxItems',...(containsConstant===true?['maxContains']:[])])if(Object.hasOwn(value,field)){
                const exact=decimal(doc.dataJson(scope.pointer+'/'+field));
                if(compare(exact,decimal('0'))>=0&&compare(exact,decimal(String(this.limit)))<=0&&exact.exponent>=0n)
                    retain(Number(exact.coefficient*10n**exact.exponent));
            }
            if(containsConstant===false&&(!Object.hasOwn(value,'minContains')||compare(decimal(doc.dataJson(scope.pointer+'/minContains')),decimal('0'))>0))retain(0);
            const child=(pointer:string)=>this.graph.scopeAs(scope.resource,pointer,'schema');
            if(!Array.isArray(value.prefixItems)&&!Array.isArray(value.items)){
                const uniform=child(scope.pointer+'/items');
                if(uniform&&constantSchemaAssertion(this.graph,uniform)===false)retain(0);
            }
            if(Array.isArray(value.prefixItems)){
                const impossible=value.prefixItems.indexOf(false);
                if(impossible>=0)retain(impossible);
                const tail=child(scope.pointer+(migrationUnevaluatedMapping(value,'unevaluatedItems')==='local'?'/unevaluatedItems':'/items'));
                if(tail&&constantSchemaAssertion(this.graph,tail)===false)retain(value.prefixItems.length);
            }
            // One conjunctive bound suffices. Unrelated recursive or dynamic
            // branches need no additional proof and cannot widen that bound.
            const local=finish();if(local!==undefined)return local;
            for(const keyword of ['allOf','anyOf','oneOf'])if(Array.isArray(value[keyword])){
                if(keyword==='allOf'){
                    for(let index=0;index<value.allOf.length;index++){
                        const nestedScope=child(scope.pointer+'/allOf/'+index);
                        if(nestedScope)retain(this.maximum(nestedScope,path));
                        const bound=finish();if(bound!==undefined)return bound;
                    }
                    continue;
                }
                const nested=value[keyword].map((_,index)=>child(scope.pointer+'/'+keyword+'/'+index))
                    .map(scope=>scope?this.maximum(scope,path):undefined);
                if(nested.length&&nested.every(bound=>bound!==undefined))retain(nested.reduce((maximum,bound)=>Math.max(maximum,bound!),0));
                const bound=finish();if(bound!==undefined)return bound;
            }
            for(const keyword of ['$ref','$dynamicRef']){
                const reference=this.graph.referenceAs(scope.resource,scope.pointer,keyword,'schema');
                if(!reference||projectSchemaReference(reference).state!=='fixed')continue;
                const target=this.graph.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
                if(target)retain(this.maximum(target,path));
                const bound=finish();if(bound!==undefined)return bound;
            }
        }
        return finish();
    }
}

function constantContainsPlan(graph:ReferenceGraph,scope:GraphScope){
    const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
    if(!value||typeof value!=='object'||Array.isArray(value)||graph.referenceObject(value,scope))return;
    const present=Object.hasOwn(value,'contains'),contains=graph.scopeAs(scope.resource,scope.pointer+'/contains','schema');
    const constant=contains?constantSchemaAssertion(graph,contains):undefined;
    if(present&&constant===undefined)return;
    const limits:Readonly<{field:'minItems'|'maxItems';raw:string}>[]=[],omitted:string[]=[];
    const minimum=present?(Object.hasOwn(value,'minContains')?doc.dataJson(scope.pointer+'/minContains'):'1'):undefined;
    let covered:GraphScope|undefined;
    if(present){
        if(constant===true){
            limits.push(Object.freeze({field:'minItems',raw:minimum!}));
            if(Object.hasOwn(value,'maxContains'))limits.push(Object.freeze({field:'maxItems',raw:doc.dataJson(scope.pointer+'/maxContains')}));
            if(Object.hasOwn(value,'unevaluatedItems')&&(typeof value.unevaluatedItems==='boolean'||matchesAll(value.unevaluatedItems))){
                omitted.push('unevaluatedItems');covered=graph.scopeAs(scope.resource,scope.pointer+'/unevaluatedItems','schema');
            }
        }else if(compare(decimal(minimum!),decimal('0'))>0)
            limits.push(Object.freeze({field:'minItems',raw:'1'}),Object.freeze({field:'maxItems',raw:'0'}));
        omitted.push('contains');
    }
    for(const field of ['minContains','maxContains'])if(Object.hasOwn(value,field))omitted.push(field);
    if(!omitted.length)return;
    return Object.freeze({contains,constant,minimum,covered,limits:Object.freeze(limits),omitted:Object.freeze(omitted)});
}

const strongerBound=(raw:string,existing:string|undefined,upper:boolean)=>existing===undefined||
    (upper?compare(decimal(raw),decimal(existing))<0:compare(decimal(raw),decimal(existing))>0);

export type MigrationConstantContainsOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
    conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];
    replacement?:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'constant-contains';result:NonNullable<ReturnType<typeof constantContainsPlan>>}>}>;
    unapplied:readonly Readonly<{scope:GraphScope;proof:Readonly<{kind:'constant-contains-items-covered';result:NonNullable<ReturnType<typeof constantContainsPlan>>}>}>[];
}>;

/** The original annotation-free truth certificate replaces only the contains
 * application. Coverage can make an actual unevaluated child unapplied; its
 * independent Schema interpretation remains a preserved output candidate. */
export function migrationConstantContainsOutput(graph:ReferenceGraph,scope:GraphScope,target:string):MigrationConstantContainsOutput|undefined {
    if(!modernFamily(scope.family)||target!=='2.0'&&target!=='3.0')return;
    const plan=constantContainsPlan(graph,scope);if(!plan)return;
    const document=graph.docs.get(scope.resource)!,fields=new Map<string,MigrationOutputOccurrence>();
    for(const limit of plan.limits){
        const original=document.dataNode(scope.pointer+'/'+limit.field);
        if(strongerBound(limit.raw,original?document.dataJson(scope.pointer+'/'+limit.field):undefined,limit.field==='maxItems'))
            fields.set(limit.field,migrationValueOccurrence(new RawJsonValue(limit.raw)));
    }
    const preserved=Object.freeze([plan.contains,plan.covered].filter((scope):scope is GraphScope=>scope!==undefined));
    return Object.freeze({fields,omitted:new Set(plan.omitted),conjunctions:Object.freeze([]),preserved,
        ...(plan.contains?{replacement:Object.freeze({context:graph,application:scope,scope:plan.contains,
            proof:Object.freeze({kind:'constant-contains' as const,result:plan})})}:{}),
        unapplied:Object.freeze(plan.covered&&plan.contains?[Object.freeze({scope:plan.covered,
            proof:Object.freeze({kind:'constant-contains-items-covered' as const,result:plan})})]:[])});
}

function arrayAlternativesPlan(graph:ReferenceGraph,scope:GraphScope){
    const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
    if(graph.referenceObject(value,scope)||!Array.isArray(value?.anyOf)||!value.anyOf.length)return;
    const choices=value.anyOf;
    if(!choices.every(choice=>typeof choice==='boolean'||choice&&typeof choice==='object'&&!Array.isArray(choice)&&
        Object.keys(choice).length===1&&Object.hasOwn(choice,'maxItems')))return;
    let selected=0;
    for(let index=1;index<choices.length;index++){
        if(choices[selected]===true)break;
        if(choices[index]===true||choices[selected]===false||choices[index]!==false&&
            compare(decimal(doc.dataJson(scope.pointer+'/anyOf/'+index+'/maxItems')),
                decimal(doc.dataJson(scope.pointer+'/anyOf/'+selected+'/maxItems')))>0)selected=index;
    }
    const scopes=choices.map((_,index)=>graph.scopeAs(scope.resource,scope.pointer+'/anyOf/'+index,'schema'));
    if(scopes.some(scope=>!scope))return;
    return Object.freeze({selected,choices:Object.freeze(scopes as GraphScope[])});
}

export type MigrationArrayAlternativesOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
    conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];
    replacement:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'array-upper-alternatives';result:NonNullable<ReturnType<typeof arrayAlternativesPlan>>}>}>;
}>;

export function migrationArrayAlternativesOutput(graph:ReferenceGraph,scope:GraphScope,target:string,
    schema:(scope:GraphScope)=>MigrationOutputOccurrence):MigrationArrayAlternativesOutput|undefined {
    if(target!=='2.0')return;
    const plan=arrayAlternativesPlan(graph,scope);if(!plan)return;
    const selected=plan.choices[plan.selected];
    return Object.freeze({fields:new Map(),omitted:new Set(['anyOf']),
        conjunctions:Object.freeze([migrationReferenceOccurrence(schema(selected))]),preserved:plan.choices,
        replacement:Object.freeze({context:graph,application:scope,scope:selected,
            proof:Object.freeze({kind:'array-upper-alternatives' as const,result:plan})})});
}
