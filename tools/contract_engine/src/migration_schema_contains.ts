import { compare, decimal } from './exact_numbers';
import { MigrationSchemaProofs, migrationExactValueIdentity } from './migration_schema_proofs';
import { FiniteMigrationDomain } from './migration_finite_domain';
import { SourceDocument, RawJsonValue } from './document';
import { migrationReferenceOccurrence, migrationValueOccurrence, type MigrationOutputOccurrence } from './migration_occurrences';
import { constantSchemaAssertion } from './schema_constant_assertions';
import type { GraphScope, ReferenceGraph } from './reference_graph';
import type { MigrationArrayBounds } from './migration_schema_arrays';
import { schemaStringComplement } from './migration_schema_string_complements';

/** Original containment/count proof, shared by final output and the legacy
 * adapter. No physical output owner contributes to this decision. */
function containsPlan(graph:ReferenceGraph,scope:GraphScope,target:string,bounds:MigrationArrayBounds){
    const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
    const contains=graph.scopeAs(scope.resource,scope.pointer+'/contains','schema');
    if(!contains||constantSchemaAssertion(graph,contains)!==undefined)return;
    const proofs=new MigrationSchemaProofs(graph),parts=proofs.conjuncts(scope),maximum=bounds.maximum(scope);
    const predicateTruth=proofs.validationConstant(contains);
    const minimum=Object.hasOwn(value,'minContains')?doc.dataJson(scope.pointer+'/minContains'):'1';
    const upper=Object.hasOwn(value,'maxContains')?doc.dataJson(scope.pointer+'/maxContains'):undefined;
    const zero=compare(decimal(minimum),decimal('0'))===0,one=compare(decimal(minimum),decimal('1'))===0;
    const noMatches=upper!==undefined&&compare(decimal(upper),decimal('0'))===0;
    const impossible=upper!==undefined&&compare(decimal(minimum),decimal(upper))>0;
    const effectiveUpper=maximum!==undefined&&upper!==undefined&&compare(decimal(upper),decimal(String(maximum)))>=0?undefined:upper;
    const position=(part:GraphScope,index:number)=>{
        const schema=graph.docs.get(part.resource)!.dataNode(part.pointer)?.value;
        if(Array.isArray(schema?.prefixItems)&&index<schema.prefixItems.length)
            return graph.scopeAs(part.resource,part.pointer+'/prefixItems/'+index,'schema');
        return graph.scopeAs(part.resource,part.pointer+'/items','schema');
    };
    const uniform=(match:boolean)=>parts.some(part=>{
        const schema=graph.docs.get(part.resource)!.dataNode(part.pointer)?.value;
        if(Array.isArray(schema?.prefixItems))return false;
        const item=graph.scopeAs(part.resource,part.pointer+'/items','schema');
        return item&&(match?proofs.implies(item,contains):proofs.disjoint(item,contains));
    });
    const forcedAll=maximum!==undefined&&!zero&&compare(decimal(String(maximum)),decimal(minimum))<=0;
    const allMatch=predicateTruth===true||forcedAll||maximum===0||uniform(true)||maximum!==undefined&&Array.from({length:maximum},(_,index)=>index)
        .every(index=>parts.some(part=>{const item=position(part,index);return item&&proofs.implies(item,contains);}));
    const noneMatch=predicateTruth===false||uniform(false)||maximum!==undefined&&Array.from({length:maximum},(_,index)=>index)
        .every(index=>parts.some(part=>{const item=position(part,index);return item&&proofs.disjoint(item,contains);}));
    const unconstrained=zero&&effectiveUpper===undefined&&proofs.annotationFree(contains);
    let complement:Record<string,unknown>|undefined;
    if(target==='2.0'&&zero&&noMatches){
        let types=new Set(['null','boolean','object','array','number','string']),known=true;
        const annotations=new Set(['title','description','default','examples','deprecated','readOnly','writeOnly','externalDocs','xml']);
        for(const part of proofs.conjuncts(contains)){
            const body=graph.docs.get(part.resource)!.dataNode(part.pointer)?.value;
            if(!body||typeof body!=='object'||Object.keys(body).some(field=>
                !['type','$id','$schema','$anchor','$dynamicAnchor','$ref','$dynamicRef','allOf'].includes(field)&&!annotations.has(field))){known=false;break;}
            if(['$ref','$dynamicRef'].some(field=>Object.hasOwn(body,field)&&!proofs.fixed(part,field))){known=false;break;}
            if(Object.hasOwn(body,'type')){
                const allowed=typeof body.type==='string'?[body.type]:body.type;
                if(!Array.isArray(allowed)||allowed.includes('integer')){known=false;break;}
                types=new Set([...types].filter(type=>allowed.includes(type)));
            }
        }
        if(known){const remaining=['null','boolean','object','array','number','string'].filter(type=>!types.has(type));
            if(remaining.length)complement={type:remaining};}
        complement??=schemaStringComplement(graph,contains);
    }
    let finiteMatches:readonly string[]|undefined;
    if(target==='3.0'&&!allMatch&&!noneMatch&&!impossible&&(!zero&&!one||effectiveUpper!==undefined&&!noMatches)&&parts.some(part=>
        graph.docs.get(part.resource)!.dataNode(part.pointer)?.value?.uniqueItems===true)){
        const candidates=new FiniteMigrationDomain(graph).values(contains);
        if(candidates!==undefined){
            const literals=new SourceDocument('['+candidates.join(',')+']','file:///busyapi-migration-containment-proof.json');
            const distinct=new Map<string,string>();
            candidates.forEach((raw,index)=>distinct.set(migrationExactValueIdentity(literals,'/'+index),raw));
            if(distinct.size<=8)finiteMatches=[...distinct.values()];
        }
    }
    if(!allMatch&&!noneMatch&&!impossible&&!unconstrained&&!complement&&finiteMatches===undefined&&
        (target!=='3.0'||!zero&&!one||effectiveUpper!==undefined&&!noMatches))return;
    return Object.freeze({contains,minimum,upper,zero,one,noMatches,impossible,allMatch,noneMatch,unconstrained,complement,finiteMatches,maximum});
}

export type MigrationContainsOutput=Readonly<{
    omitted:ReadonlySet<string>;conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];
    replacement:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;
        proof:Readonly<{kind:'contains-count';result:NonNullable<ReturnType<typeof containsPlan>>}>}>;
}>;

/** Count tests suppress their predicate annotations. A separate successful
 * item application delivers those annotations exactly once per matching item.
 * Every child points to its intended final occurrence, including finite exact
 * literals; no generated text is parsed or repaired. */
export function migrationSchemaContainsOutput(graph:ReferenceGraph,scope:GraphScope,target:string,bounds:MigrationArrayBounds,
    schema:(scope:GraphScope)=>MigrationOutputOccurrence):MigrationContainsOutput|undefined {
    if(target!=='2.0'&&target!=='3.0')return;
    const plan=containsPlan(graph,scope,target,bounds);if(!plan)return;
    const {contains,minimum,upper,zero,one,noMatches,impossible,allMatch,noneMatch,unconstrained,complement,finiteMatches,maximum}=plan;
    const document=graph.docs.get(scope.resource)!;
    const conjunctions:MigrationOutputOccurrence[]=[],limits=new Map<string,MigrationOutputOccurrence>();
    const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>({kind:'mapping',fields:new Map(fields)});
    const array=(members:readonly MigrationOutputOccurrence[]):MigrationOutputOccurrence=>({kind:'array',members});
    let predicate:MigrationOutputOccurrence|undefined;
    const reference=()=>migrationReferenceOccurrence(predicate??=schema(contains));
    const bound=(name:string,raw:string,upper:boolean)=>{
        const original=document.dataNode(scope.pointer+'/'+name),order=original?compare(decimal(raw),decimal(document.dataJson(original.pointer))):undefined;
        if(order===undefined||(upper?order<0:order>0))limits.set(name,migrationValueOccurrence(new RawJsonValue(raw)));
    };
    const annotationApplication=()=>mapping([['items',mapping([['anyOf',array([reference(),mapping([['not',reference()]])])]])]]);
    if(unconstrained){
        // Count bounds already impose no assertion, and the predicate has no
        // instance metadata. Original coverage consumers have their own
        // captured selection proof; this application needs no tautology.
    }else if(impossible||noneMatch&&!zero){bound('minItems','1',false);bound('maxItems','0',true);}
    else if(allMatch){
        bound('minItems',minimum,false);if(upper!==undefined)bound('maxItems',upper,true);
        if(maximum!==0)conjunctions.push(mapping([['items',reference()]]));
    }else if(finiteMatches!==undefined){
        const alternatives:MigrationOutputOccurrence[]=[];
        for(let mask=0;mask<2**finiteMatches.length;mask++){
            let count=0;for(let index=0;index<finiteMatches.length;index++)if(mask&(1<<index))count++;
            if(compare(decimal(String(count)),decimal(minimum))<0||upper!==undefined&&compare(decimal(String(count)),decimal(upper))>0)continue;
            alternatives.push(finiteMatches.length?mapping([['allOf',array(finiteMatches.map((raw,index)=>{
                const test=mapping([['not',mapping([['type',migrationValueOccurrence('array')],['items',mapping([['not',mapping([
                    ['allOf',array([reference(),mapping([['enum',migrationValueOccurrence(new RawJsonValue('['+raw+']'))]])])],
                ])]])]])]]);
                return mask&(1<<index)?test:mapping([['not',test]]);
            }))]]):mapping([]));
        }
        const nonArray=mapping([['not',mapping([['type',migrationValueOccurrence('array')],['items',mapping([])]])]]);
        conjunctions.push(mapping([['anyOf',array([nonArray,...(alternatives.length?[mapping([['anyOf',array(alternatives)]])]:[])])]]));
        conjunctions.push(annotationApplication());
    }else if(!noneMatch&&!(target==='2.0'&&unconstrained)){
        if(noMatches)conjunctions.push(mapping([['items',complement?migrationValueOccurrence(complement):mapping([['not',reference()]])]]));
        else{
            if(one)conjunctions.push(mapping([['not',mapping([['type',migrationValueOccurrence('array')],['items',mapping([['not',reference()]])]])]]));
            conjunctions.push(annotationApplication());
        }
    }
    if(limits.size)conjunctions.unshift(mapping(limits));
    return Object.freeze({omitted:new Set(['contains','minContains','maxContains']),conjunctions:Object.freeze(conjunctions),preserved:Object.freeze([contains]),
        replacement:Object.freeze({context:graph,application:scope,scope:contains,proof:Object.freeze({kind:'contains-count',result:plan})})});
}
