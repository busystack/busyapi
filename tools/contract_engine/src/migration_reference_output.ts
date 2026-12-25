import {escape,SourceError} from './document';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {SourceLocation} from './source_plan';
import {modernFamily} from './specification';
import {schemaDefinitionKeywords} from './schema_definitions';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaReference} from './migration_schema_references';
import type {MigrationBooleanSchema} from './migration_boolean_schema';
import {migrationAddressOccurrence,migrationValueOccurrence,
    type MigrationOutputOccurrence,type MigrationSchemaProjection} from './migration_occurrences';

export type MigrationReferenceOutput=Readonly<{
    fields:ReadonlyMap<string,MigrationOutputOccurrence>;omitted:ReadonlySet<string>;
    conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];history:readonly SourceLocation[];
    retain?:true;boolean?:MigrationOutputOccurrence;additionalProperties?:MigrationOutputOccurrence;
}>;

/** Reference and Boolean requirements are captured once over the original
 * contexts. Each call consumes only this actual contextual Schema's records;
 * final membership and semantic addressing remain the compiler's authority.
 * A dynamic reference's static endpoint is not a selected dynamic candidate. */
export function compileMigrationReferenceOutput(context:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    callbacks:Readonly<{
        references:readonly MigrationSchemaReference[];boolean?:MigrationBooleanSchema;requiredAnchor?:boolean;
        schema:(context:ReferenceGraph,scope:GraphScope,projection?:MigrationSchemaProjection)=>MigrationOutputOccurrence;
        application?:MigrationSchemaProjection;
        selected?:(field:string)=>boolean;
    }>):MigrationReferenceOutput {
    const document=context.docs.get(scope.resource)!,raw=document.dataNode(scope.pointer)!.value;
    const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set<string>(),conjunctions:MigrationOutputOccurrence[]=[],preserved:GraphScope[]=[],history:SourceLocation[]=[];
    const origin=(pointer=scope.pointer)=>({document,pointer,context,scope});
    const value=(value:unknown):MigrationOutputOccurrence=>Object.freeze({...migrationValueOccurrence(value),origin:origin(),nativeKind:'schema'});
    const selected=(name:string)=>callbacks.selected?.(name)!==false;
    const result=(extra:Pick<MigrationReferenceOutput,'retain'|'boolean'|'additionalProperties'>={}):MigrationReferenceOutput=>
        Object.freeze({fields,omitted,conjunctions:Object.freeze(conjunctions),preserved:Object.freeze(preserved),history:Object.freeze(history),...extra});
    if(callbacks.boolean){
        const fact=callbacks.boolean;
        return result({boolean:value(fact.assertion),...(fact.additionalPropertiesParent?{additionalProperties:value(fact.value)}:{})});
    }
    if(!raw||typeof raw!=='object'||Array.isArray(raw))return result();
    const modern=modernFamily(target),replacement=context.referenceObject(raw,scope);
    let retain:true|undefined;
    if(replacement&&modern){
        const siblings=callbacks.references.flatMap(reference=>reference.ignoredSiblings).filter(selected);
        if(siblings.length&&issue(scope,'migration.reference.ignored-siblings',
            'The target would activate ignored Reference Object siblings; explicitly discard those preserved values or revise the source',
            'decision',['discard-ignored-siblings'])){
            for(const name of siblings)omitted.add(name);
            retain=true;
        }
    }
    if(replacement&&scope.family==='3.0'&&target==='2.0'){
        // These siblings have no source interpretation. Their captured values
        // survive as history rather than unsupported Swagger Schema fields.
        const siblings=callbacks.references.flatMap(reference=>reference.ignoredSiblings).filter(selected);
        for(const name of siblings)omitted.add(name);
        if(siblings.length)retain=true;
    }
    if(!replacement&&!modern){
        if(Object.hasOwn(raw,'$schema'))omitted.add('$schema');
        if(modernFamily(scope.family)){
            for(const name of ['$id','$anchor'])if(Object.hasOwn(raw,name))omitted.add(name);
            for(const keyword of schemaDefinitionKeywords)if(selected(keyword)&&document.dataNode(scope.pointer+'/'+keyword)){
                omitted.add(keyword);history.push({resource:scope.resource,pointer:scope.pointer+'/'+keyword});
                for(const name of document.dataNode(scope.pointer+'/'+keyword)!.children.keys()){
                    const child=context.scopeAs(scope.resource,scope.pointer+'/'+keyword+'/'+escape(name),'schema');
                    if(child)preserved.push(child);
                }
            }
        }
        if(selected('$dynamicAnchor')&&Object.hasOwn(raw,'$dynamicAnchor')){
            if(callbacks.requiredAnchor)issue({...scope,pointer:scope.pointer+'/$dynamicAnchor'},'migration.schema.dynamic-anchor',
                'A captured dynamic reference can select this anchor; older-family scope specialization remains required','implementation');
            else omitted.add('$dynamicAnchor');
        }
    }
    for(const fact of callbacks.references){
        const {keyword,reference,projection}=fact;if(!selected(keyword))continue;
        const at=scope.pointer+'/'+escape(keyword);
        if(projection.state==='unresolved'){
            if(keyword==='$dynamicRef'&&!modern)issue({...scope,pointer:at},'migration.schema.dynamic-reference',
                'The captured schema reference must resolve before conversion to an older family','source-incomplete');
            continue;
        }
        if(!modern&&projection.state!=='fixed'){
            issue({...scope,pointer:at},'migration.schema.dynamic-reference',
                'Captured matching anchors can select different schemas; older-family dynamic-scope specialization is not implemented','implementation');
            continue;
        }
        const endpoint=projection.state==='fixed'?fact.target:
            context.scopeAs(reference.targetResource!,reference.targetPointer!,'schema');
        if(!endpoint)throw new SourceError('migration.output.reference','A typed Schema reference lost its original target');
        const targetOccurrence=callbacks.schema(context,endpoint),planned=migrationAddressOccurrence(targetOccurrence,origin(at),
            modern?keyword:'$ref',modern&&keyword==='$dynamicRef'?reference.dynamic?.anchor:undefined),
            address=callbacks.application?Object.freeze({...planned,application:callbacks.application}):planned;
        if(!modern&&fact.mode==='applicator'){
            omitted.add(keyword);
            conjunctions.push(Object.freeze({kind:'mapping',fields:new Map([['$ref',address]])}));
        }else fields.set(keyword,address);
    }
    return result(retain?{retain}:{});
}
