import {escape} from './document';
import type {ReferenceGraph} from './reference_graph';
import type {SourceLocation} from './source_plan';

/** Literal data obligations are shared by planning and the independent final
 * check. A proof operand does not require another asserting Schema owner. */
export function migrationPayloads(graph:ReferenceGraph):readonly SourceLocation[] {
    const captured=new Map<string,SourceLocation>();
    const add=(resource:string,pointer:string)=>captured.set(JSON.stringify([resource,pointer]),{resource,pointer});
    for(const scope of graph.scopes.values()){
        const doc=graph.docs.get(scope.resource)!,node=doc.dataNode(scope.pointer)!;
        for(const name of Object.keys(node.value??{}))if(name.startsWith('x-'))add(scope.resource,scope.pointer+'/'+escape(name));
        const fields=scope.kind==='example'?['value','dataValue','serializedValue']:scope.kind==='schema'?['example','default','enum']:['media','parameter','header'].includes(scope.kind)?['example']:[];
        for(const name of fields)if(node.children.has(name))add(scope.resource,scope.pointer+'/'+name);
        if(scope.family==='2.0'&&scope.kind==='response')for(const name of doc.dataNode(scope.pointer+'/examples')?.children.keys()??[])add(scope.resource,scope.pointer+'/examples/'+escape(name));
    }
    return [...captured.values()];
}
