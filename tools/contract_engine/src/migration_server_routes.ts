import { escape, SourceError } from './document';
import type { ReferenceGraph, OperationOccurrence, GraphScope } from './reference_graph';
import type { MigrationIssue } from './migration_schema';
import { sourceValueIdentity } from './source_plan';
import { ParameterSemantics } from './parameter_semantics';
import { capturedMigrationOccurrence, type MigrationOutputOccurrence } from './migration_occurrences';
import type { MigrationServerDomain } from './migration_servers';

export type MigrationServerRoute={context:ReferenceGraph;operation:OperationOccurrence;path:string};
/** The request assembler appends paths; it does not resolve a route as a URI
 * reference (which would discard the Server path for a leading slash). */
export function migrationJoinedPath(base:string,path:string):string {
 return !base||base==='/'?path:(base.endsWith('/')?base.slice(0,-1):base)+path;
}

/** Validate the complete destination inventory before any CST owner moves.
 * Templated routes with different parameter names cannot share a Swagger key,
 * even when the methods differ. No decoded value becomes an authored key. */
export function checkMigrationServerRoutes(routes:readonly MigrationServerRoute[],issue:MigrationIssue):boolean {
 let valid=true,work=0;
 const literal=(path:string)=>path.split(/(\{[^{}]+\})/gu).map(part=>/^\{[^{}]+\}$/u.test(part)?part:part.replace(/%[0-9a-f]{2}/giu,part=>{
  const char=String.fromCharCode(parseInt(part.slice(1),16));return /[A-Za-z0-9_.~-]/u.test(char)?char:part.toUpperCase();
 }).replace(/[^\x21-\x7e]/gu,char=>encodeURIComponent(char))).join('');
 for(let index=0;index<routes.length;index++)for(const previous of routes.slice(0,index)){
  if(++work>2000000)throw new SourceError('limit.migration.routes','Route collision proof exceeds 2000000 pairs');
  const route=routes[index];if(route.context.root!==previous.context.root||
      route.path===route.operation.path&&previous.path===previous.operation.path)continue;
  const a=literal(route.path),b=literal(previous.path),shape=(path:string)=>path.replace(/\{[^{}]+\}/gu,'{}');
  const identical=a===b,templates=shape(a)===shape(b),sameMethod=route.operation.method===previous.operation.method;
  const overlaps=(first:string,last:string)=>{
   const tokens=(part:string)=>part.split(/(\{[^{}]+\})/gu).flatMap(token=>/^\{[^{}]+\}$/u.test(token)?[null]:[...token]);
   const x=tokens(first),y=tokens(last),pending:[number,number][]=[[0,0]],seen=new Set<string>();
   while(pending.length){
    if(++work>2000000)throw new SourceError('limit.migration.routes','Template overlap proof exceeds 2000000 states');
    const [i,j]=pending.pop()!,id=i+':'+j;if(seen.has(id))continue;seen.add(id);
    if(i===x.length&&j===y.length)return true;
    if(i<x.length&&x[i]===null)pending.push([i+1,j]);
    if(j<y.length&&y[j]===null)pending.push([i,j+1]);
    if(i<x.length&&j<y.length&&(x[i]===null||y[j]===null||x[i]===y[j]))pending.push([i+(x[i]===null?0:1),j+(y[j]===null?0:1)]);
   }
   return false;
  };
  const left=a.split('/'),right=b.split('/');
  const ambiguous=left.length===right.length&&left.every((part,index)=>overlaps(part,right[index]));
  // Concrete paths have defined precedence. Crossing template routes do not.
  const crossed=ambiguous&&a.includes('{')&&b.includes('{')&&!templates;
  if(identical&&sameMethod||!identical&&templates||crossed){
   valid=false;issue(route.operation.source,'migration.server.route-collision',
    'Server relocation makes '+route.operation.method.toUpperCase()+' '+route.path+' conflict with '+previous.operation.method.toUpperCase()+' '+previous.path,
    'target-representation');
  }
 }
 return valid;
}

export type MigrationServerRouteApplication=Readonly<{
 context:ReferenceGraph;scope:GraphScope;chain:readonly GraphScope[];
 routes:readonly MigrationServerRoute[];occurrences:readonly MigrationOutputOccurrence[];
}>;
export type MigrationServerPathsOutput=Readonly<{
 context:ReferenceGraph;root:string;paths:MigrationOutputOccurrence;preserved:readonly GraphScope[];
 applications:readonly MigrationServerRouteApplication[];
}>;

/** Compose final executable memberships from original route facts. Whole
 * Path Item moves keep their native occurrence; only actual splits/merges
 * bind inherited Parameters locally. Independent native targets keep their
 * own occurrence through the caller's existing placement, never a holder. */
export function compileMigrationServerRoutes(domains:readonly MigrationServerDomain[],issue:MigrationIssue,callbacks:Readonly<{
 native:(context:ReferenceGraph,scope:GraphScope)=>MigrationOutputOccurrence;
 operation:(context:ReferenceGraph,operation:OperationOccurrence,inherited:readonly GraphScope[])=>MigrationOutputOccurrence;
}>):readonly MigrationServerPathsOutput[] {
 const routes=domains.flatMap(domain=>domain.routes);
 if(!checkMigrationServerRoutes(routes,issue))return Object.freeze([]);
 const groupKey=(route:MigrationServerRoute)=>JSON.stringify([route.context.root,route.operation.pathItem.resource,route.operation.pathItem.pointer]);
 const groups=new Map<string,MigrationServerRoute[]>(),sourcePaths=new Map<string,Set<string>>(),changed=new Set<string>();
 const pathKey=(context:ReferenceGraph,path:string)=>JSON.stringify([context.root,path]);
 for(const route of routes){
  const id=groupKey(route),group=groups.get(id)??[];group.push(route);groups.set(id,group);
  const path=pathKey(route.context,route.operation.path),owners=sourcePaths.get(path)??new Set<string>();owners.add(id);sourcePaths.set(path,owners);
  if(route.path!==route.operation.path)changed.add(id);
 }
 // Methods arriving at an occupied key must not inherit its Parameters.
 const pending=[...changed];
 for(let index=0;index<pending.length;index++)for(const route of groups.get(pending[index])!)
  for(const id of sourcePaths.get(pathKey(route.context,route.path))??[])if(!changed.has(id)){changed.add(id);pending.push(id);}
 const results:MigrationServerPathsOutput[]=[];
 for(const domain of domains){
  const context=domain.graph,selected=[...changed].filter(id=>groups.get(id)![0].context===context);
  const document=context.docs.get(domain.root)!,pathsScope=context.scopeAs(domain.root,'/paths','path-map')!,original=document.dataNode('/paths')!;
  if(!original){
   results.push(Object.freeze({context,root:domain.root,paths:{kind:'mapping' as const,fields:new Map(),nativeKind:'path-map'},preserved:Object.freeze([]),applications:Object.freeze([])}));
   continue;
  }
  const fields=new Map<string,MigrationOutputOccurrence>(),omitted=new Set(selected.map(id=>groups.get(id)![0].operation.path)),preserved=new Set<GraphScope>();
  for(const [name,node]of original.children){
   if(omitted.has(name))continue;
   const scope=context.scopeAs(domain.root,node.pointer,'path-item');
   fields.set(name,scope?callbacks.native(context,scope):capturedMigrationOccurrence(document,node.pointer,{context,scope:pathsScope,opaque:true}));
  }
  const destinations=new Map<string,MigrationServerRoute[]>();
  for(const id of selected)for(const route of groups.get(id)!){
   const group=destinations.get(route.path)??[];group.push(route);destinations.set(route.path,group);
  }
  const parameters=new ParameterSemantics(context);
  const entering=new Set(context.entryReferences().filter(edge=>edge.kind==='path-item'&&edge.resolution==='resolved')
   .map(edge=>JSON.stringify([edge.targetResource,edge.targetPointer])));
  for(const id of selected){
   const item=groups.get(id)![0].operation.pathItem,scope=context.scopeAs(item.resource,item.pointer,'path-item')!;
   if(entering.has(JSON.stringify([item.resource,item.pointer])))preserved.add(scope);
  }
  for(const [path,group]of destinations){
   const first=group[0],item=first.operation.pathItem,scope=context.scopeAs(item.resource,item.pointer,'path-item')!;
   if(item.resource!==domain.root||!item.pointer.startsWith('/paths/')){
    issue(item,'migration.server.route-owner','The executable route has no captured entry Path Item owner','unavailable-proof');continue;
   }
   const complete=groups.get(groupKey(first))!;
   if(group.length===complete.length&&group.every(route=>groupKey(route)===groupKey(first)&&route.path===path)&&
       !original.children.has(path)&&context.pathItem(scope).chain.length===1){
    const native=callbacks.native(context,scope);
    if(native.kind==='captured'||native.kind==='mapping'){
     const members=new Map(native.fields);
     for(const route of group)members.set(route.operation.method,callbacks.operation(context,route.operation,[]));
     fields.set(path,{...native,fields:members});omitted.delete(path);continue;
    }
   }
   const members=new Map<string,MigrationOutputOccurrence>(),metadata=new Map<string,string>();
   const addMetadata=(item:GraphScope)=>{
    for(const [name,field]of context.pathItem(item).fields){
     if(['operation','operation-map'].includes(field.kind)||['servers','parameters','$ref','summary','description'].includes(name))continue;
     const input=context.docs.get(field.resource)!,identity=sourceValueIdentity(input,field.pointer),previous=metadata.get(name),
      owner=context.scopeAs(field.resource,field.pointer.slice(0,field.pointer.lastIndexOf('/')),'path-item')??item;
     if(previous!==undefined){
      if(previous!==identity)issue(field,'migration.server.route-metadata','Relocated methods require conflicting Path Item metadata at '+path,'target-representation');
      else {const member=members.get(name)!;members.set(name,{...member,origins:[...member.origins??[],{document:input,pointer:field.pointer,context,scope:owner,opaque:true}]});}
     }else {metadata.set(name,identity);members.set(name,capturedMigrationOccurrence(input,field.pointer,{context,scope:owner,...(field.kind==='data'?{opaque:true as const}:{})}));}
    }
   };
   // An otherwise empty destination can still own extension metadata.
   const occupied=context.scopeAs(domain.root,'/paths/'+escape(path),'path-item');
   if(occupied&&!sourcePaths.has(pathKey(context,path)))addMetadata(occupied);
   const seenItems=new Set<GraphScope>();
   for(const route of group){
    const source=context.scopeAs(route.operation.pathItem.resource,route.operation.pathItem.pointer,'path-item')!;
    if(!seenItems.has(source)){seenItems.add(source);addMetadata(source);}
    if(members.has(route.operation.method)){
     issue(route.operation.source,'migration.server.route-collision','A relocated method already occupies '+path,'target-representation');continue;
    }
    const inherited=parameters.operation(route.operation.source.resource,route.operation.source.pointer,route.operation.pathItem).visible
     .filter(parameter=>parameter.inherited).map(parameter=>context.scopeAs(parameter.source.resource,parameter.source.pointer,'parameter')!);
    members.set(route.operation.method,callbacks.operation(context,route.operation,Object.freeze(inherited)));
   }
   const captured=context.docs.get(scope.resource)!,node=captured.dataNode(scope.pointer)!;
   fields.set(path,{...capturedMigrationOccurrence(captured,scope.pointer,{context,scope}) as Extract<MigrationOutputOccurrence,{kind:'captured'}>,fields:members,
    origins:[...seenItems].filter(source=>source!==scope).map(source=>({document:context.docs.get(source.resource)!,pointer:source.pointer,context,scope:source})),
    omitted:new Set([...node.children.keys()].filter(name=>!members.has(name))),nativeKind:'path-item',
    application:{identity:JSON.stringify(['server-route',context.root,path])}});omitted.delete(path);
  }
  const applications=selected.flatMap(id=>{
   const routes=groups.get(id)!,item=routes[0].operation.pathItem,scope=context.scopeAs(item.resource,item.pointer,'path-item')!,view=context.pathItem(scope);
   if(view.chain.length<2)return [];
   return [Object.freeze({context,scope,chain:Object.freeze(view.chain.map(at=>context.scopeAs(at.resource,at.pointer,'path-item')!)),
    routes:Object.freeze(routes),occurrences:Object.freeze([...new Set(routes.map(route=>fields.get(route.path)!))])})];
  });
  results.push(Object.freeze({context,root:domain.root,paths:{...capturedMigrationOccurrence(document,'/paths',{context,scope:pathsScope}) as Extract<MigrationOutputOccurrence,{kind:'captured'}>,fields,omitted,nativeKind:'path-map'},preserved:Object.freeze([...preserved]),applications:Object.freeze(applications)}));
 }
 return Object.freeze(results);
}
