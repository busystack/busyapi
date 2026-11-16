import {escape} from './document';
import type {GraphScope,ReferenceGraph} from './reference_graph';
import type {SourcePlan} from './source_plan';
import {restrictedBooleanSchema} from './migration_schema_values';
import {MigrationSchemaOwners} from './migration_schema_owners';

export type MigrationInactiveAnnotationsOutput=Readonly<{
    omitted:ReadonlySet<string>;conjunctions:readonly never[];preserved:readonly GraphScope[];
}>;

/** False native annotations impose no target assertion. Any separately typed
 * Schema at the same captured scalar remains an independent original entry. */
export function compileMigrationInactiveAnnotationsOutput(context:ReferenceGraph,scope:GraphScope,target:string):MigrationInactiveAnnotationsOutput|undefined {
    if(target!=='2.0'||scope.family==='2.0')return;
    const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(context.referenceObject(value,scope))return;
    const omitted=new Set<string>(),preserved:GraphScope[]=[];
    for(const name of ['writeOnly','deprecated'])if(value?.[name]===false){
        omitted.add(name);const child=context.scopeAs(scope.resource,scope.pointer+'/'+escape(name),'schema');
        if(child)preserved.push(child);
    }
    return omitted.size?Object.freeze({omitted,conjunctions:Object.freeze([] as const),preserved:Object.freeze(preserved)}):undefined;
}

/** OAS 3.0.4 Schema Object fixed fields: writeOnly/deprecated default to false.
 * Their inactive values impose neither a directional rule nor deprecation.
 * Swagger has no corresponding fields. Remove only these false annotations;
 * a modern value also referenced as a boolean schema keeps a separate owner.
 * Active annotations still require their own faithful representation. */
export function migrateInactiveSchemaAnnotations(graph:ReferenceGraph,scope:GraphScope,source:SourcePlan,
    sources:ReadonlyMap<string,SourcePlan>,target:string,owners:MigrationSchemaOwners):void {
    const output=compileMigrationInactiveAnnotationsOutput(graph,scope,target);if(!output)return;
    for(const field of output.omitted){
        const original=scope.pointer+'/'+escape(field),current=source.current(original,scope.resource);
        if(current===undefined||!source.doc.dataNode(current))continue;
        if(output.preserved.some(child=>child.pointer===original)){
            const retained=owners.move({resource:scope.resource,pointer:original},source,current,'annotation',
                {context:owners.contextOf(scope)??graph,layout:'array-item'});
            const entry=sources.get(retained.resource)!,destination=retained.pointer;
            // The graph may retain this independent schema role separately
            // from its physical annotation field. Lower its boolean value
            // after moving it, without giving the annotation object meaning.
            if(entry.doc.dataNode(destination)?.value===false)entry.set(destination,restrictedBooleanSchema(false,target));
        }else source.remove(current,true,true,true);
    }
}
