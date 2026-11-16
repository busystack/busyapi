import {escape,RawJsonValue,SourceError} from './document';
import {graphInput} from './source_capture';
import {evaluateSchemas} from './schema_evaluation';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {SourcePlan} from './source_plan';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {MigrationSchemaProofs} from './migration_schema_proofs';
import {MigrationArrayBounds} from './migration_schema_arrays';
import {discardInactiveMigrationSchema} from './migration_schema_conditions';
import type {GraphReference} from './reference_graph';
import {restrictedBooleanSchema} from './migration_schema_values';
import {compare,decimal} from './exact_numbers';
import {schemaContext} from './schema_context';
import {migrationUnevaluatedMapping} from './migration_schema_unevaluated';
import type {ExternalExampleResourcePacket} from './external_examples';
import {modernFamily} from './specification';
import {finiteTupleItemApplications} from './migration_schema_tuples';
import {migrationReferenceOccurrence,migrationValueOccurrence,
    type MigrationOutputOccurrence,type MigrationSchemaProjection} from './migration_occurrences';

/** Finite domains are exhaustive supersets, never a selection of samples.
 * The original captured evaluator filters them under the source dialect.
 * Limits abandon the proof; no finite cutoff is substituted for infinity. */
export class FiniteMigrationDomain {
    private work=0;
    private readonly proofs:MigrationSchemaProofs;
    constructor(private readonly graph:ReferenceGraph){this.proofs=new MigrationSchemaProofs(graph);}
    private bounded(values:string[]):string[]|undefined {
        if(values.length>2048||values.reduce((bytes,value)=>bytes+value.length,0)>8*1024*1024)return;
        return [...new Set(values)];
    }
    values(scope:GraphScope,active=new Set<string>()):string[]|undefined {
        const id=JSON.stringify([scope.resource,scope.pointer]);
        if(++this.work>50000||active.size>=128||active.has(id))return;
        const next=new Set(active).add(id),parts=this.proofs.conjuncts(scope);
        const value=(scope:GraphScope)=>this.graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
        for(const part of parts){
            const doc=this.graph.docs.get(part.resource)!,schema=value(part);
            if(schema===false)return [];
            if(this.graph.referenceObject(schema,part))continue;
            if(Object.hasOwn(schema??{},'const'))return [doc.dataJson(part.pointer+'/const')];
            if(Array.isArray(schema?.enum))return this.bounded(schema.enum.map((_:unknown,index:number)=>doc.dataJson(part.pointer+'/enum/'+index)));
            if(schema?.type==='boolean')return ['false','true',...(part.family==='3.0'&&schema.nullable===true?['null']:[])];
            if(schema?.type==='null')return ['null'];
        }
        const finiteExtras=(kind:string)=>parts.flatMap(part=>{
            const type=value(part)?.type;
            if(type===kind&&part.family==='3.0'&&value(part).nullable===true)return ['null'];
            return Array.isArray(type)&&type.includes(kind)&&type.every(type=>[kind,'null','boolean'].includes(type))?
                [type.includes('null')?'null':undefined,...(type.includes('boolean')?['false','true']:[])].filter((item):item is string=>item!==undefined):[];
        });
        const typed=(kind:string)=>parts.some(part=>{
            if(this.graph.referenceObject(value(part),part))return false;
            const type=value(part)?.type;
            return type===kind||Array.isArray(type)&&type.includes(kind)&&type.every(type=>[kind,'null','boolean'].includes(type));
        });
        if(typed('integer')){
            let lower:bigint|undefined,upper:bigint|undefined;
            for(const part of parts){
                const doc=this.graph.docs.get(part.resource)!,schema=value(part);
                if(this.graph.referenceObject(schema,part))continue;
                for(const field of ['minimum','exclusiveMinimum','maximum','exclusiveMaximum']){
                    if(typeof schema?.[field]!=='number')continue;
                    const exact=decimal(doc.dataJson(part.pointer+'/'+field));
                    // Huge exponents cannot enter a bounded enumeration. A
                    // budget refusal is not an approximation to that domain.
                    if(exact.exponent>4096n||exact.exponent < -4096n)return;
                    const denominator=exact.exponent<0n?10n**(-exact.exponent):1n;
                    const numerator=exact.exponent>0n?exact.coefficient*10n**exact.exponent:exact.coefficient;
                    const quotient=numerator/denominator,remainder=numerator%denominator;
                    const floor=quotient-(remainder<0n?1n:0n),ceil=quotient+(remainder>0n?1n:0n);
                    const low=field==='minimum'||field==='exclusiveMinimum';
                    const strict=field.startsWith('exclusive')||schema[low?'exclusiveMinimum':'exclusiveMaximum']===true;
                    const bound=low?(strict?floor+1n:ceil):(strict?ceil-1n:floor);
                    if(low)lower=lower===undefined||bound>lower?bound:lower;
                    else upper=upper===undefined||bound<upper?bound:upper;
                }
            }
            if(lower!==undefined&&upper!==undefined){
                if(upper-lower>2047n)return;
                const literals:string[]=[];
                for(let item=lower;item<=upper;item++)literals.push(String(item));
                return this.bounded([...literals,...finiteExtras('integer')]);
            }
        }
        if(typed('string')&&parts.some(part=>!this.graph.referenceObject(value(part),part)&&value(part)?.maxLength===0))
            return ['""',...finiteExtras('string')];
        if(typed('number')){
            const lower=parts.find(part=>!this.graph.referenceObject(value(part),part)&&typeof value(part)?.minimum==='number');
            const upper=parts.find(part=>!this.graph.referenceObject(value(part),part)&&typeof value(part)?.maximum==='number');
            if(lower&&upper){
                const low=this.graph.docs.get(lower.resource)!.dataJson(lower.pointer+'/minimum');
                const high=this.graph.docs.get(upper.resource)!.dataJson(upper.pointer+'/maximum');
                if(compare(decimal(low),decimal(high))>=0)return this.bounded([low,...finiteExtras('number')]);
            }
        }
        for(const part of parts)for(const keyword of ['anyOf','oneOf'])if(Array.isArray(value(part)?.[keyword])){
            const all:string[]=[];let complete=true;
            for(let index=0;index<value(part)[keyword].length;index++){
                const child=this.graph.scopeAs(part.resource,part.pointer+'/'+keyword+'/'+index,'schema');
                const literals=child?this.values(child,next):undefined;
                if(literals===undefined){complete=false;break;}all.push(...literals);
            }
            if(complete)return this.bounded(all);
        }
        const object=parts.some(part=>value(part)?.type==='object'||Array.isArray(value(part)?.type)&&
            value(part).type.includes('object')&&value(part).type.every(type=>['object','null','boolean'].includes(type)));
        if(object)for(const part of parts){
            const schema=value(part);
            if(schema?.additionalProperties!==false||schema.patternProperties)continue;
            let objects=['{}'];
            for(const name of Object.keys(schema.properties??{})){
                let candidates:string[]|undefined;
                for(const owner of parts){
                    const child=this.graph.scopeAs(owner.resource,owner.pointer+'/properties/'+escape(name),'schema');
                    if(child){candidates=this.values(child,next);if(candidates!==undefined)break;}
                }
                if(candidates===undefined)return;
                const products=[...objects];
                for(const original of objects)for(const item of candidates){
                    products.push(original.slice(0,-1)+(original==='{}'?'':',')+JSON.stringify(name)+':'+item+'}');
                    if(products.length>2048)return;
                }
                const bounded=this.bounded(products);if(!bounded)return;objects=bounded;
            }
            return this.bounded([...objects,...finiteExtras('object')]);
        }
        const array=parts.some(part=>value(part)?.type==='array'||Array.isArray(value(part)?.type)&&
            value(part).type.includes('array')&&value(part).type.every(type=>['array','null','boolean'].includes(type)));
        if(array){
            const maximum=new MigrationArrayBounds(this.graph).maximum(scope);if(maximum===undefined)return;
            let current=['[]'],arrays=['[]'];
            for(let index=0;index<maximum;index++){
                let candidates:string[]|undefined;
                for(const owner of parts){
                    const schema=value(owner),keyword=Array.isArray(schema?.prefixItems)?'prefixItems':Array.isArray(schema?.items)?'items':undefined;
                    const pointer=keyword&&index<schema[keyword].length?owner.pointer+'/'+keyword+'/'+index:
                        keyword==='items'?undefined:owner.pointer+(migrationUnevaluatedMapping(schema,'unevaluatedItems')==='local'?'/unevaluatedItems':'/items');
                    const child=pointer===undefined?undefined:schemaContext(this.graph,owner.resource,pointer);
                    if(child){candidates=this.values(child,next);if(candidates!==undefined)break;}
                }
                if(candidates===undefined)return;
                const products:string[]=[];
                for(const original of current)for(const item of candidates){
                    products.push(original.slice(0,-1)+(original==='[]'?'':',')+item+']');
                    if(products.length+arrays.length>2048)return;
                }
                current=products;arrays.push(...current);
                if(!current.length)break;
            }
            return this.bounded([...arrays,...finiteExtras('array')]);
        }
    }
}

type FiniteDomainProof=Readonly<{
    fields:readonly string[];accepted:readonly string[];
    tupleItems?:ReturnType<typeof finiteTupleItemApplications>;uniformItems:boolean;
}>;

/** One policy selects and proves the original finite application. Availability
 * is original field membership in the occurrence path, or the legacy adapter's
 * surviving field membership. Evaluated instances always use the same captured
 * source language; a missing proof is never a finite approximation. */
async function finiteDomainProof(graph:ReferenceGraph,scope:GraphScope,target:string,
    exampleResources:readonly ExternalExampleResourcePacket[],flatItems:boolean,available:ReadonlySet<string>):Promise<FiniteDomainProof|undefined> {
    if(target!=='2.0'&&target!=='3.0')return;
    const doc=graph.docs.get(scope.resource)!,value=doc.dataNode(scope.pointer)?.value;
    if(!value||typeof value!=='object'||Array.isArray(value)||graph.referenceObject(value,scope))return;
    const localTail=migrationUnevaluatedMapping(value,'unevaluatedItems')==='local';
    if(available.has('unevaluatedProperties'))return;
    const positional=target==='3.0'||target==='2.0'&&flatItems?(modernFamily(scope.family)&&Array.isArray(value.prefixItems)?'prefixItems':scope.family==='2.0'&&Array.isArray(value.items)?'items':undefined):undefined;
    const positionalFields=positional?[positional,...(positional==='prefixItems'?(Object.hasOwn(value,'items')?['items']:localTail?['unevaluatedItems']:[]):[])]:[];
    const dependencyFields=target==='2.0'&&modernFamily(scope.family)?['if','then','else','dependentRequired','dependentSchemas'].filter(field=>Object.hasOwn(value,field)):[];
    const containmentFields=modernFamily(scope.family)&&Object.hasOwn(value,'contains')?
        ['contains','minContains','maxContains'].filter(field=>Object.hasOwn(value,field)):[];
    const logicalFields=target==='2.0'?['anyOf','oneOf','not'].filter(field=>Object.hasOwn(value,field)):[];
    const evaluatedFields=modernFamily(scope.family)&&available.has('unevaluatedItems')&&!localTail?['unevaluatedItems']:[];
    const coveredConjunction=Object.hasOwn(value,'unevaluatedItems')&&Array.isArray(value.allOf)?['allOf']:[];
    // The exhaustive source evaluation covers their conjunction. Leaving a
    // pure conditional/dependency behind after folding positional assertions
    // would obstruct a finite language already proved by this same capture.
    const fields=[...new Set([...positionalFields.filter(field=>available.has(field)),...dependencyFields,...containmentFields,...logicalFields,...evaluatedFields,...coveredConjunction])];
    if(!fields.length||fields.some(field=>!available.has(field)))return;
    const proofs=new MigrationSchemaProofs(graph),names=new Set(Object.keys(value.properties??{}));let annotatedTuple=false;
    for(const field of fields){
        if(['dependentRequired','minContains','maxContains'].includes(field))continue;
        const node=doc.dataNode(scope.pointer+'/'+field)!;
        const schemas=['dependentSchemas','prefixItems','allOf','anyOf','oneOf'].includes(field)||field==='items'&&node.kind==='array'?
            [...node.children.keys()].map(key=>scope.pointer+'/'+field+'/'+escape(key)):[scope.pointer+'/'+field];
        const maximum=positional?new MigrationArrayBounds(graph).maximum(scope):undefined;
        for(const original of schemas){
            if(positional&&positionalFields.includes(field)&&maximum!==undefined&&(
                field===positional&&Number(original.slice(original.lastIndexOf('/')+1))>=maximum||
                field!==positional&&maximum<=value[positional].length))continue;
            const schema=graph.scopeAs(scope.resource,original,'schema');
            if(!schema)return;
            if(!(field==='allOf'?proofs.annotationsCoveredByItems(schema):
                positional||field==='contains'||field==='unevaluatedItems'||logicalFields.includes(field)?proofs.annotationFree(schema):proofs.annotationsCoveredByProperties(schema,names))){
                // Only direct positional applications obtain guarded owners.
                // Other annotations still require their existing inverse.
                if(target!=='3.0'||positional!=='prefixItems'||!positionalFields.includes(field))return;
                annotatedTuple=true;
            }
        }
    }
    // Without an explicit tail, source coverage ends at the last prefix. The
    // uniform target coverage is safe only when no accepted array reaches it.
    if(positional==='prefixItems'&&!Object.hasOwn(value,'items')&&!localTail){
        const maximum=new MigrationArrayBounds(graph).maximum(scope);
        if(maximum===undefined||maximum>value.prefixItems.length)return;
    }
    const candidates=new FiniteMigrationDomain(graph).values(scope);if(candidates===undefined)return;
    const capture=graphInput(graph);
    const range=doc.dataNode(scope.pointer)!.range;
    if((capture.resources.reduce((bytes,resource)=>bytes+resource.text.length,0)+exampleResources.reduce((bytes,resource)=>bytes+(resource.state==='available'?resource.byteLength:0),0))*Math.ceil(candidates.length/4)>128*1024*1024)
        throw new SourceError('limit.migration.finite-work','Exhaustive finite-domain evaluation exceeds its captured-source work budget',range,'unsupported',{...scope,range});
    const accepted:string[]=[];
    // Small independent batches preserve complete native diagnostics, including
    // negative instances, without treating a truncated finding list as proof.
    for(let offset=0;offset<candidates.length;offset+=4){
        const batch=candidates.slice(offset,offset+4),checked=await evaluateSchemas({...capture,snapshot:'migration-finite-source:'+offset,exampleResources,runtimeInstances:['request-body','response-body'].flatMap(subject=>batch.map(text=>({subject,location:'finite-domain',text,
                schema:{resource:scope.resource,pointer:scope.pointer}}))),
        });
        if(!checked.complete||checked.findings.some(value=>value.severity==='error')||checked.runtimeEvaluations.length!==batch.length*2||checked.runtimeEvaluations.some(value=>!value.complete))
            throw new SourceError('migration.proof.finite-incomplete','The exhaustive finite-domain source evaluation did not complete',range,'unsupported',{...scope,range});
        for(const [index,text]of batch.entries()){
            const request=checked.runtimeEvaluations[index].valid,response=checked.runtimeEvaluations[index+batch.length].valid;
            if(request!==response)return;
            if(response)accepted.push(text);
        }
    }
    const tupleItems=annotatedTuple?finiteTupleItemApplications(graph,scope,accepted):undefined;
    if(annotatedTuple&&!tupleItems)return;
    return Object.freeze({fields:Object.freeze(fields),accepted:Object.freeze(accepted),
        ...(tupleItems?{tupleItems:Object.freeze(tupleItems.map(branch=>Object.freeze({schema:branch.schema,values:Object.freeze(branch.values)})))}:{}),
        uniformItems:!!positional||evaluatedFields.length>0});
}

export type MigrationFiniteDomainOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
    conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];retained:readonly string[];
    replacement:Readonly<{context:ReferenceGraph;application:GraphScope;scopes:readonly GraphScope[];
        proof:Readonly<{kind:'finite-domain';result:FiniteDomainProof}>}>;
}>;

/** Exhaustively proved application fields become final occurrences. Source
 * metadata and independent interpretations remain with the generic compiler;
 * the finite certificate does not replace an entire original Schema target. */
export async function compileMigrationFiniteDomainOutput(graph:ReferenceGraph,scope:GraphScope,target:string,
    exampleResources:readonly ExternalExampleResourcePacket[],callbacks:Readonly<{
        schema:(context:ReferenceGraph,scope:GraphScope,projection?:MigrationSchemaProjection)=>MigrationOutputOccurrence;
    }>,flatItems=false):Promise<MigrationFiniteDomainOutput|undefined> {
    const document=graph.docs.get(scope.resource)!,node=document.dataNode(scope.pointer);
    if(!node)return;
    const proof=await finiteDomainProof(graph,scope,target,exampleResources,flatItems,new Set(node.children.keys()));if(!proof)return;
    const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set(proof.fields),preserved=new Set<GraphScope>(),replaced=new Set<GraphScope>(),retained:string[]=[];
    const mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>Object.freeze({kind:'mapping',fields:new Map(fields)});
    const array=(members:readonly MigrationOutputOccurrence[]):MigrationOutputOccurrence=>Object.freeze({kind:'array',members:Object.freeze(members)});
    const exact=(raw:string)=>migrationValueOccurrence(new RawJsonValue(raw));
    const assertion=proof.accepted.length?mapping([['enum',exact('['+proof.accepted.join(',')+']')]]):migrationValueOccurrence(restrictedBooleanSchema(false,target));
    for(const name of proof.fields){
        const pointer=scope.pointer+'/'+name,member=document.dataNode(pointer)!;
        const captured=graph.scopeAs(scope.resource,pointer,'schema');if(captured)preserved.add(captured);
        if(['dependentRequired','minContains','maxContains'].includes(name)){retained.push(name);continue;}
        if(['dependentSchemas','prefixItems','allOf','anyOf','oneOf'].includes(name)||name==='items'&&member.kind==='array')
            for(const key of member.children.keys()){
                const child=graph.scopeAs(scope.resource,pointer+'/'+escape(key),'schema');if(child){preserved.add(child);replaced.add(child);}
            }
        else if(captured)replaced.add(captured);
    }
    if(proof.tupleItems?.length)fields.set('items',mapping([['anyOf',array(proof.tupleItems.map(branch=>mapping([['allOf',array([
        mapping([['enum',exact('['+branch.values.join(',')+']')]]),migrationReferenceOccurrence(callbacks.schema(graph,branch.schema))
    ])]])))]]));
    else if(proof.uniformItems)fields.set('items',mapping([]));
    if(fields.has('items'))omitted.delete('items');
    const candidates=Object.freeze([...preserved]);
    return Object.freeze({fields,omitted,conjunctions:Object.freeze([assertion]),preserved:candidates,retained:Object.freeze(retained),
        replacement:Object.freeze({context:graph,application:scope,scopes:Object.freeze([...replaced]),
            proof:Object.freeze({kind:'finite-domain' as const,result:proof})})});
}

export async function migrateFiniteSchemaDomain(graph:ReferenceGraph,scope:GraphScope,source:SourcePlan,target:string,
    owners:MigrationSchemaOwners,references:readonly GraphReference[],exampleResources:readonly ExternalExampleResourcePacket[],flatItems=false):Promise<boolean> {
    const doc=graph.docs.get(scope.resource)!,pointer=source.current(scope.pointer,scope.resource);
    if(pointer===undefined||graph.literalContainer(scope.resource,scope.pointer)!==undefined||graph.hasOverlappingScope(scope.resource,scope.pointer))return false;
    const proof=await finiteDomainProof(graph,scope,target,exampleResources,flatItems,new Set(source.doc.dataNode(pointer)?.children.keys()??[]));if(!proof)return false;
    const {fields,accepted,tupleItems}=proof;
    const retire=(original:string)=>{
        const material=source.current(original,scope.resource);if(material===undefined||!material.startsWith(pointer+'/'))return;
        if(tupleItems?.some(branch=>branch.schema.resource===scope.resource&&branch.schema.pointer===original)){
            owners.move({resource:scope.resource,pointer:original},source,material,'finite_tuple_item',{context:graph,layout:'array-item'});return;
        }
        // An enclosing unevaluatedItems projection can consume the original
        // contains predicate even when no authored $ref enters it directly.
        // Keep that predicate in the common allocator through finite folding.
        if(original===scope.pointer+'/contains'){
            owners.move({resource:scope.resource,pointer:original},source,material,'finite_contains',{context:graph,layout:'array-item'});return;
        }
        discardInactiveMigrationSchema(graph,{resource:scope.resource,pointer:original},source,owners,references);
        const current=source.current(original,scope.resource);
        if(current!==undefined)owners.move({resource:scope.resource,pointer:original},source,current,'finite_schema',{context:graph,layout:'array-item'});
    };
    for(const field of fields){
        const original=scope.pointer+'/'+field;
        if(['dependentRequired','minContains','maxContains'].includes(field)){
            const current=source.current(original,scope.resource);if(current!==undefined)owners.retainLiteralValue({resource:scope.resource,pointer:original},source,current,'dependency_names');
        }else if(['dependentSchemas','prefixItems','allOf','anyOf','oneOf'].includes(field)||field==='items'&&doc.dataNode(original)?.kind==='array'){
            for(const key of doc.dataNode(original)!.children.keys())
                retire(original+'/'+escape(key));
            const current=source.current(original,scope.resource);if(current!==undefined)source.remove(current,true,true,true);
        }else retire(original);
    }
    const collection=pointer+'/allOf';owners.admit(source,3);
    if(!source.doc.dataNode(collection))source.set(collection,[]);
    const branch=collection+'/'+source.doc.dataNode(collection).children.size;
    if(accepted.length)source.exact(branch,'{"enum":['+accepted.join(',')+']}');
    else source.set(branch,restrictedBooleanSchema(false,target));
    // A successful unevaluatedItems application finishes coverage of every
    // present item. Scalar, annotation-free U schemas may therefore fold with
    // the exhaustive assertion while the target retains complete coverage.
    if(tupleItems?.length)source.exact(pointer+'/items','{"anyOf":['+tupleItems.map(branch=>'{"allOf":[{"enum":['+branch.values.join(',')+']},{"$ref":'+
        JSON.stringify(owners.reference(owners.uniqueLocation(branch.schema).location,target))+'}]}').join(',')+']}');
    else if(proof.uniformItems)source.set(pointer+'/items',{});
    return true;
}
