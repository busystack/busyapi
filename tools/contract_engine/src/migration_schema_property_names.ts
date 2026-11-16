import type {GraphScope,ReferenceGraph,GraphReference} from './reference_graph';
import type {SourcePlan} from './source_plan';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import type {MigrationIssue} from './migration_schema';
import {restrictedBooleanSchema} from './migration_schema_values';
import {discardInactiveMigrationSchema} from './migration_schema_conditions';
import {migrationValueOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';

export type MigrationNameRestriction=Readonly<{names:readonly string[]|undefined;excluded?:readonly string[]}>;

/** A finite assertion on string property names; undefined names means no
 * restriction, while an absent proof means this shape has no finite mapping.
 * Shared with finite pattern selection, so the two mappings cannot disagree. */
export function finitePropertyNameSet(value:unknown):Readonly<{names:readonly string[]|undefined}>|undefined {
    if(typeof value==='boolean')return {names:value?undefined:[]};
    if(value===null||typeof value!=='object'||Array.isArray(value))return;
    const fields=new Map<string,unknown>(Object.entries(value));
    if([...fields.keys()].some(name=>!['type','enum','const'].includes(name)))return;
    let names:string[]|undefined;
    const enumeration=fields.get('enum');
    if(Array.isArray(enumeration))names=enumeration.filter((name:unknown):name is string=>typeof name==='string');
    if(fields.has('const')){
        const constant=fields.get('const');
        names=typeof constant==='string'&&(names===undefined||names.includes(constant))?[constant]:[];
    }
    const type=fields.get('type');
    if(fields.has('type')&&!(Array.isArray(type)?type.includes('string'):type==='string'))names=[];
    return {names};
}

export function migrationPropertyNamesOutput(graph:ReferenceGraph,scope:GraphScope,target:string,issue:MigrationIssue,
    capturedProof?:MigrationNameRestriction):Readonly<{
        omitted:ReadonlySet<string>;conjunctions:readonly MigrationOutputOccurrence[];preserved:readonly GraphScope[];
    }>|undefined {
    if(target!=='2.0'&&target!=='3.0')return;
    const original=scope.pointer+'/propertyNames',node=graph.docs.get(scope.resource)!.dataNode(original);
    if(!node)return;
    const proof:MigrationNameRestriction|undefined=finitePropertyNameSet(node.value)??capturedProof;if(!proof)return;
    if(proof.names&&proof.names.length>2048){
        issue({...scope,pointer:original},'limit.migration.property-names','Finite property-name conversion exceeds 2048 named properties','implementation');return;
    }
    const conjunctions:MigrationOutputOccurrence[]=[],mapping=(fields:Iterable<readonly [string,MigrationOutputOccurrence]>):MigrationOutputOccurrence=>({kind:'mapping',fields:new Map(fields)});
    if(proof.excluded?.length)conjunctions.push(mapping([['properties',mapping(proof.excluded.map(name=>
        [name,migrationValueOccurrence(restrictedBooleanSchema(false,target))] as const))]]));
    else if(proof.names!==undefined)conjunctions.push(proof.names.length?
        mapping([['properties',mapping(proof.names.map(name=>[name,mapping([])] as const))],['additionalProperties',migrationValueOccurrence(false)]]):
        mapping([['maxProperties',migrationValueOccurrence(0)]]));
    const schema=graph.scopeAs(scope.resource,original,'schema');
    return Object.freeze({omitted:new Set(['propertyNames']),conjunctions:Object.freeze(conjunctions),preserved:Object.freeze(schema?[schema]:[])});
}

/** Core 2020-12 §10.3.2.4 always evaluates property names as strings. For
 * annotation-free finite enum/const/type schemas, a closed properties map
 * expresses exactly the same object assertion in both restricted families.
 * Its own allOf branch leaves existing value schemas and additionalProperties
 * in their original evaluation scope. Non-objects remain unaffected.
 * Captured finite/cofinite and string-domain certificates extend this mapping;
 * applicable annotations on names require their own representation proof. */
export function migrateSchemaPropertyNames(graph:ReferenceGraph,scope:GraphScope,
    source:SourcePlan,pointer:string,owners:MigrationSchemaOwners,issue:MigrationIssue,references:readonly GraphReference[],
    capturedProof?:MigrationNameRestriction,target='3.0'):void {
    const original=scope.pointer+'/propertyNames',node=graph.docs.get(scope.resource)!.dataNode(original);
    if(!node||!source.doc.dataNode(pointer+'/propertyNames'))return;
    const value=node.value;
    const direct=finitePropertyNameSet(value),proof=direct??capturedProof;if(!proof)return;
    const names=proof.names;
    if(names&&names.length>2048){
        issue({...scope,pointer:original},'limit.migration.property-names','Finite property-name conversion exceeds 2048 named properties','implementation');return;
    }
    const overlapping=graph.literalContainer(scope.resource,scope.pointer)!==undefined||
        graph.hasOverlappingScope(scope.resource,scope.pointer)||
        [...graph.interpretedScopes()].some(use=>use.resource===scope.resource&&
            (use.pointer===original||use.pointer.startsWith(original+'/'))&&
            (graph.hasOverlappingScope(use.resource,use.pointer)||use.kind==='schema'&&graph.literalContainer(use.resource,use.pointer)!==undefined));
    if(overlapping){
        issue({...scope,pointer:original},'migration.schema.property-name-owner','This property-name schema also has literal or object uses requiring semantic owner specialization','implementation');return;
    }
    const at=source.current(original,scope.resource);
    if(at===undefined){
        issue({...scope,pointer:original},'migration.schema.property-name-owner','The property-name schema has no unique surviving planning owner','implementation');return;
    }
    const referenced=owners.hasConsumers({resource:scope.resource,pointer:original},references);
    // The closed-properties branch represents the assertion, but does not own
    // its exact enum/const data operands. Retain that schema through the common
    // owner even without an independent reference, rather than dropping data
    // provenance or altering a separately interpreted operand's consumers.
    const literalOperands=node.kind==='object'&&(node.children.has('enum')||node.children.has('const'));
    if(referenced||literalOperands&&direct!==undefined)
        owners.move({resource:scope.resource,pointer:original},source,at,'property_names',{context:graph,layout:capturedProof?'array-item':undefined});
    else discardInactiveMigrationSchema(graph,{resource:scope.resource,pointer:original},source,owners,references);
    if(names===undefined&&!capturedProof?.excluded?.length)return;
    owners.admit(source,4);
    const collection=pointer+'/allOf';
    if(!source.doc.dataNode(collection))source.set(collection,[]);
    const branch=collection+'/'+source.doc.dataNode(collection).children.size;
    source.set(branch,capturedProof?.excluded?{properties:Object.fromEntries(capturedProof.excluded.map(name=>[name,restrictedBooleanSchema(false,target)]))}:
        names!.length?{properties:Object.fromEntries(names!.map(name=>[name,{}])),additionalProperties:false}:{maxProperties:0});
    source.presentationChanges.push(branch);
}
