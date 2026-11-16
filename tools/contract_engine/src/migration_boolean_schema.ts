import {SourceError} from './document';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {SourcePlan} from './source_plan';
import {MigrationSchemaOwners} from './migration_schema_owners';
import {restrictedBooleanSchema} from './migration_schema_values';
import {projectSchemaReference} from './schema_reference_projection';
import {modernFamily} from './specification';

export type MigrationBooleanSchema=Readonly<{
    context:ReferenceGraph;scope:GraphScope;value:boolean;assertion:boolean|Readonly<Record<string,unknown>>;
    additionalPropertiesParent?:GraphScope;independentlyReferenced:boolean;
}>;

/** A boolean additionalProperties field and an independently referenced Schema
 * share captured truth, not target representation. The final occurrence compiler
 * retains the native field and supplies a separate Schema representation when
 * required, without moving provenance out of its containing object. */
export function migrationBooleanSchemas(contexts:readonly ReferenceGraph[],target:string,selected?:ReadonlyMap<ReferenceGraph,ReadonlySet<GraphScope>>):readonly MigrationBooleanSchema[] {
    const referenced=new Set<GraphScope>(),facts:MigrationBooleanSchema[]=[];let work=0;
    const inspect=(count=1)=>{if((work+=count)>2000000)throw new SourceError('limit.migration.boolean','Boolean Schema inspection exceeds 2000000 captured states');};
    for(const context of contexts)for(const reference of selected?context.references:context.entryReferences()){
        if(selected&&!selected.get(context)?.has(context.referenceOwner(reference)!))continue;
        inspect(1+(reference.dynamic?.candidates.length??0));
        if(reference.kind!=='schema'||reference.connection)continue;
        const projection=projectSchemaReference(reference);
        const targets=projection.state==='fixed'?[projection.target]:projection.state==='dynamic'?projection.candidates:[];
        for(const target of targets){const scope=context.scopeAs(target.resource,target.pointer,'schema');if(scope)referenced.add(scope);}
    }
    for(const context of contexts)for(const scope of selected?.get(context)??context.entryScopes()){
        inspect();if(scope.kind!=='schema')continue;
        const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;if(typeof value!=='boolean')continue;
        const parent=scope.pointer.endsWith('/additionalProperties')?context.scopeAs(scope.resource,scope.pointer.slice(0,-'/additionalProperties'.length),'schema'):undefined;
        const field=parent&&context.schemaParentsOf(scope).includes(parent)?parent:undefined;
        const assertion=modernFamily(target)?value:restrictedBooleanSchema(value,target);
        if(typeof assertion==='object'){
            if(Array.isArray(assertion.allOf)){for(const member of assertion.allOf)Object.freeze(member);Object.freeze(assertion.allOf);}
            if(assertion.not&&typeof assertion.not==='object')Object.freeze(assertion.not);
            Object.freeze(assertion);
        }
        facts.push(Object.freeze({context,scope,value,assertion,...(field?{additionalPropertiesParent:field}:{}),independentlyReferenced:referenced.has(scope)}));
    }
    return Object.freeze(facts);
}

// The existing restricted-family writer remains until its occurrence consumer
// lands. It is not moved into the coordinator or used by native output planning.
export class BooleanSchemaMigration {
    private readonly referenced=new Set<string>();
    constructor(private readonly graph:ReferenceGraph,
        private readonly target:string,private readonly owners:MigrationSchemaOwners,contexts:readonly ReferenceGraph[]){
        for(const reference of contexts.flatMap(context=>context.entryReferences())){
            if(reference.kind==='schema'&&!reference.connection&&reference.resolution==='resolved')
                this.referenced.add(JSON.stringify([reference.targetResource,reference.targetPointer]));
        }
    }

    lower(scope:GraphScope,source:SourcePlan,pointer:string,value:boolean):void {
        const context=this.owners.contextOf(scope)??this.graph;
        const parent=scope.pointer.slice(0,scope.pointer.lastIndexOf('/'));
        const field=scope.pointer.endsWith('/additionalProperties')&&
            pointer===source.current(parent,scope.resource)+'/additionalProperties'&&
            context.scopeAs(scope.resource,parent,'schema')!==undefined;
        if(!field){source.set(pointer,restrictedBooleanSchema(value,this.target));return;}
        if(!this.referenced.has(JSON.stringify([scope.resource,scope.pointer])))return;

        const owner=this.owners.reserve(scope,'additional'),entry=owner.source,destination=owner.location.pointer;
        this.owners.admit(source,4);if(entry!==source)this.owners.admit(entry,4);
        this.owners.copyInto(source,pointer,owner.location);
        // The copy now owns incoming schema references. Leaving this physical
        // field in its target set would make reference repair ambiguous. Its
        // containing object's provenance still retains the unchanged field.
        for(const locations of source.originSets())locations.delete(pointer);
        entry.set(destination,restrictedBooleanSchema(value,this.target));
        entry.presentationChanges.push(destination);
    }
}
