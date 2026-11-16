import type { GraphScope, ReferenceGraph } from './reference_graph';
import type { MigrationIssue } from './migration_schema';
import { restrictedBooleanSchema } from './migration_schema_values';
import { migrationValueOccurrence, type MigrationOutputOccurrence } from './migration_occurrences';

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
