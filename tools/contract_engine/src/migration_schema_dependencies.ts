import { escape } from './document';
import type { GraphScope, ReferenceGraph } from './reference_graph';
import type { MigrationPropertyPresence } from './migration_property_presence';
import { MigrationSchemaProofs } from './migration_schema_proofs';
import { schemaGuardProjection, guardProjectionScopes } from './migration_guard_projection';

export function dependencyProjection(graph:ReferenceGraph,scope:GraphScope,trigger:string,requirements:MigrationPropertyPresence,
    proofs=new MigrationSchemaProofs(graph)){
    const schema=graph.scopeAs(scope.resource,scope.pointer+'/dependentSchemas/'+escape(trigger),'schema');
    const context={unconditional:(name:string)=>requirements.unconditional(scope,name),
        present:(name:string)=>name===trigger||requirements.requires(scope,name),absent:(name:string)=>requirements.absent(scope,name),assumptions:[scope]};
    return schema?(requirements.requires(scope,trigger)?schemaGuardProjection(graph,schema,{domains:new Set(['object']),...context},proofs):undefined)??
        schemaGuardProjection(graph,schema,{property:trigger,...context},proofs):undefined;
}
export function dependencyProjectionScopes(graph:ReferenceGraph,scope:GraphScope,requirements:MigrationPropertyPresence):readonly GraphScope[]{
    const node=graph.docs.get(scope.resource)!.dataNode(scope.pointer+'/dependentSchemas');
    if(node?.kind!=='object')return [];
    const proofs=new MigrationSchemaProofs(graph);
    return [...node.children.keys()].flatMap(trigger=>{
        const projection=dependencyProjection(graph,scope,trigger,requirements,proofs);
        return projection?guardProjectionScopes(graph,projection):[];
    });
}

/** Prefer the native conjunction when every property dependency already has
 * a captured presence/absence proof. Whole-instance enum folding would encode
 * the body's type in a form that cannot subsequently shed an outer guard. */
export function nativeSchemaDependencies(graph:ReferenceGraph,scope:GraphScope,requirements:MigrationPropertyPresence):boolean {
    const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
    if(!value||typeof value!=='object'||!['dependentRequired','dependentSchemas'].some(field=>Object.hasOwn(value,field))||
        ['if','then','else'].some(field=>Object.hasOwn(value,field)))return false;
    for(const field of ['dependentRequired','dependentSchemas'])if(Object.hasOwn(value,field)&&
        (!value[field]||typeof value[field]!=='object'||Array.isArray(value[field])))return false;
    const properties=Object.entries(value.dependentRequired??{}).every(([trigger,names])=>Array.isArray(names)&&
        (requirements.absent(scope,trigger)||requirements.requires(scope,trigger)||requirements.forbidden(scope,trigger)||
            names.every(name=>typeof name==='string'&&(name===trigger||requirements.unconditional(scope,name)))));
    // A required trigger on an object-only body uses the existing direct
    // dependent-schema conjunction, including its annotations. Its children
    // still undergo their ordinary vocabulary conversion independently.
    const schemas=Object.keys(value.dependentSchemas??{}).every(trigger=>requirements.absent(scope,trigger)||
        requirements.forbidden(scope,trigger)||requirements.objectOnly(scope)&&requirements.requires(scope,trigger));
    return properties&&schemas;
}
