import {modernFamily} from './specification';
import {finiteServerVariableValues,finiteServerUrls} from './server_semantics';
import type {GraphScope,ReferenceGraph,OperationOccurrence} from './reference_graph';
import type {SourcePlan} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {migrationOperationUses,type MigrationOperationUse} from './migration_operation_contexts';
import {serverTemplate} from './derived_bundle';
import {migrationJoinedPath,type MigrationServerRoute} from './migration_server_routes';

/** Meaning belongs to original captured uses; the final layout binds these
 * facts to its Root, Operation and Server-variable occurrences. */
export type MigrationServerVariableDefault=Readonly<{
 graph:ReferenceGraph;scope:GraphScope;value:string;enumValues:readonly string[];
}>;
export type MigrationServerDomain=Readonly<{
 graph:ReferenceGraph;root:string;host:string;basePath:string;schemes:readonly string[];
 operations:readonly Readonly<{use:MigrationOperationUse;schemes:readonly string[]}>[];
 routes:readonly MigrationServerRoute[];retainedServers:readonly GraphScope[];
}>;

/** 3.0 §4.7.6 sends the declared default even outside its recommended enum.
 * Modern families require membership. Appending only that already permitted
 * value retains every substitution while satisfying the target requirement. */
export function migrationServerVariableDefaults(graph:ReferenceGraph,from:string,target:string):readonly MigrationServerVariableDefault[] {
 if(from!=='3.0'||!modernFamily(target))return [];
 const defaults:MigrationServerVariableDefault[]=[];
 for(const scope of graph.entryScopes()){
  if(scope.kind!=='server-variable'||scope.family!==from)continue;
  const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
  const choices=finiteServerVariableValues(value);
  if(!choices||!Array.isArray(value.enum)||value.enum.includes(value.default))continue;
  defaults.push(Object.freeze({graph,scope,value:value.default,enumValues:Object.freeze([...value.enum])}));
 }
 return Object.freeze(defaults);
}

export function migrateServerVariableDefaults(graph:ReferenceGraph,sources:Map<string,SourcePlan>,from:string,target:string,issue:MigrationIssue):void {
 for(const {scope,value}of migrationServerVariableDefaults(graph,from,target)){
  // A shared variable can have several material uses after common ownership.
  // Update only live Server-variable roles; historical/literal copies retain
  // the original authored enum. No second owner table is required.
  const original=scope.pointer+'/enum';let retained=false;
  for(const [resource,source]of sources){
   const locations=resource===scope.resource?source.origins.get(original):source.foreignOrigins.get(scope.resource+'#'+original);
   for(const pointer of [...locations??[]]){
    if(!graph.scopeAs(resource,pointer.slice(0,-5),'server-variable'))continue;
    const node=source.doc.dataNode(pointer);if(node?.kind!=='array')continue;
    retained=true;if(!node.value.includes(value))source.set(pointer+'/'+node.children.size,value);
   }
  }
  if(!retained)issue({...scope,pointer:original},'migration.server.variable-owner','No captured material Server-variable enum survives common ownership','unavailable-proof');
 }
}

/** Request invariants compare exhaustive effective URL choices when finite.
 * Unbounded templates keep the established template/variable proof instead. */
export function migrationServerSignature(servers:readonly {url:string;base:string;variables:unknown}[]):unknown {
 const finite=servers.map(server=>finiteServerUrls(server,server.base));
 if(finite.every((urls):urls is readonly string[]=>urls!==undefined))return {default:finite[0]?.[0]&&(()=>{const url=new URL(finite[0][0]);url.hash='';return url.href;})(),urls:[...new Set(finite.flat().map(value=>{
  const url=new URL(value);url.hash='';return url.href;
 }))].sort()};
 return servers.map(server=>({url:serverTemplate(server.url,server.base,server.variables),variables:
  Object.entries(server.variables??{}).map(([name,value])=>{
   const choices=finiteServerVariableValues(value);
   return [name,{...Object.fromEntries(Object.entries(value as Record<string,unknown>).filter(([field])=>field!=='enum'&&field!=='defaultOutsideEnumAllowed')),
    ...(choices?{enum:[...choices].sort()}: {})}];
  }).sort(([a],[b])=>String(a).localeCompare(String(b)))}));
}

/** Swagger permits protocol alternatives and operation-level schemes, but
 * shares one host/basePath. Prove every substitution and inherited occurrence
 * before writing that representation. Descriptions keep standard doc owners. */
export function migrationServerDomains(graph:ReferenceGraph,from:string,issue:MigrationIssue,
 contexts:readonly ReferenceGraph[]):readonly MigrationServerDomain[] {
 const domains:MigrationServerDomain[]=[],operations=new Map<string,string>();
 for(const [resource,specification]of graph.specifications){
  if(specification.family!==from)continue;
  const context=contexts.find(context=>context.root===resource)??graph;
  const routes:MigrationServerRoute[]=[],operationChoices:MigrationServerDomain['operations'][number][]=[];
  type Field={resource:string;pointer:string};
  const choices=(field:Field|undefined):readonly URL[]|undefined=>{
   const declared=field?context.docs.get(field.resource)!.dataNode(field.pointer)?.value:undefined;
   const servers=declared===undefined||field?.pointer==='/servers'&&Array.isArray(declared)&&!declared.length?[{url:'/'}]:declared;
   const base=context.retrievals.get(field?.resource??resource)!;
   // An explicitly empty local array has no Server choices, rather than
   // inheriting the root. Do not invent a host for that unsupported context.
   if(!Array.isArray(servers)||!servers.length){issue(field??{resource,pointer:'/servers'},'migration.server.empty','No effective Server choices establish a Swagger host','unavailable-proof');return;}
   const urls:URL[]=[];
   for(const [index,server]of servers.entries()){
    const at={resource:field?.resource??resource,pointer:(field?.pointer??'/servers')+'/'+index};
    if(typeof server?.url==='string'&&/\$\$?\{/u.test(server.url)){
     issue({...at,pointer:at.pointer+'/url'},'migration.server.environment-template','This Server also uses execution-environment interpolation; no captured equivalence proof lowers that variable context into Swagger choices','unavailable-proof');return;
    }
    const finite=finiteServerUrls(server,base);
    if(!finite){issue({...at,pointer:at.pointer+'/url'},'migration.server.variable-domain','No exhaustive Server-variable domain establishes a fixed Swagger host and basePath','unavailable-proof');return;}
    for(const value of finite){
     const url=new URL(value);
     const relativeFile=url.protocol==='file:'&&!url.host&&new URL(context.retrievals.get(resource)!).protocol==='file:';
     const compatible=relativeFile||['http:','https:','ws:','wss:'].includes(url.protocol)&&Boolean(url.host);
     if(!compatible||url.search||url.username||url.password){
      issue({...at,pointer:at.pointer+'/url'},'migration.server.url','This effective Server URL has a scheme, authority or query that Swagger host/basePath/schemes cannot express','target-representation');return;
     }
     url.hash='';urls.push(url);
    }
   }
   return urls;
  };
  const rootField=context.docs.get(resource)!.dataNode('/servers')?{resource,pointer:'/servers'}:undefined;
  const sameAuthority=(url:URL,host:string)=>{
   try{return new URL(url.protocol+'//'+host+url.pathname).href===url.href;}catch{return false;}
  };
  const uses=[...migrationOperationUses(context)].filter(use=>use.source.family===from).map(use=>{
   const declaration=context.docs.get(use.source.resource)!.dataNode(use.source.pointer)!;
   const path=use.pathItem&&context.pathItem(use.pathItem);
   const field=declaration.children.has('servers')?{resource:use.source.resource,pointer:use.source.pointer+'/servers'}:path?.fields.get('servers')??rootField;
   return {use,field};
  });
  const rootUsed=uses.some(entry=>entry.field?.resource===rootField?.resource&&entry.field?.pointer===rootField?.pointer);
  const root=rootUsed||!uses.length?choices(rootField):undefined;
  if((rootUsed||!uses.length)&&!root?.length)continue;
  const effective=uses.map(entry=>({...entry,urls:entry.field?.resource===rootField?.resource&&entry.field?.pointer===rootField?.pointer?root:choices(entry.field)}));
  const defaults=rootUsed?root:effective.find(entry=>entry.urls?.length)?.urls??root;
  if(!defaults?.length)continue;
  const fixed=defaults[0],all=effective.length?effective.flatMap(entry=>entry.urls??[]):[...root];
  let host=all.map(url=>url.host).find(host=>all.every(url=>sameAuthority(url,host)));
  if(host===undefined){
   issue({resource,pointer:'/servers'},'migration.server.targets','These Servers select distinct authorities; Swagger shares one host','target-representation');continue;
  }
  if(rootUsed&&root.some(url=>url.pathname!==root[0].pathname)){
   issue({resource,pointer:'/servers'},'migration.server.targets','These root Server alternatives select distinct paths; Swagger cannot retain those choices in one route','target-representation');continue;
  }
  // Retain the original shared base when possible. Otherwise '/' permits the
  // exact Server path to become a literal prefix of each target route.
  const basePath=all.every(url=>url.pathname===fixed.pathname)?fixed.pathname:'/';
  const schemes=(urls:readonly URL[])=>Object.freeze([...new Set(urls.filter(url=>url.protocol!=='file:').map(url=>url.protocol.slice(0,-1)))]);
  const operationKey=(use:MigrationOperationUse|OperationOccurrence)=>JSON.stringify([use.source.resource,use.source.pointer,use.method,use.pathItem?.resource,use.pathItem?.pointer]);
  const occurrences=new Map<string,OperationOccurrence[]>();
  for(const operation of context.operations())if(operation.role==='operation'){
   const key=operationKey(operation),values=occurrences.get(key)??[];values.push(operation);occurrences.set(key,values);
  }
  for(const {use,field,urls}of effective){
   const scope=use.source;if(!urls?.length)continue;
   if(urls.some(url=>url.pathname!==urls[0].pathname)){
    issue(field??scope,'migration.server.operation-path','This operation has Server alternatives requiring different Swagger route keys','target-representation');continue;
   }
   for(const operation of occurrences.get(operationKey(use))??[]){
    const path=basePath===urls[0].pathname?operation.path:migrationJoinedPath(urls[0].pathname,operation.path);
    routes.push({context,operation,path});
   }
   const selectedSchemes=schemes(urls),signature=JSON.stringify(selectedSchemes),id=scope.resource+'#'+scope.pointer,previous=operations.get(id);
   if(previous!==undefined&&previous!==signature){issue(scope,'migration.server.operation-context','Independent inherited Server choices still require separate operation owners','unavailable-proof');continue;}
   operations.set(id,signature);
   operationChoices.push(Object.freeze({use,schemes:selectedSchemes}));
  }
  domains.push(Object.freeze({graph:context,root:resource,host,basePath,schemes:schemes(defaults),
   operations:Object.freeze(operationChoices),routes:Object.freeze(routes),retainedServers:Object.freeze(
    [...context.entryScopes()].filter(scope=>scope.family===from&&scope.kind==='server-array'))}));
 }
 return Object.freeze(domains);
}

export function downgradeServers(graph:ReferenceGraph,sources:Map<string,SourcePlan>,from:string,
 issue:MigrationIssue,owners:MigrationSchemaOwners,contexts:readonly ReferenceGraph[]):MigrationServerRoute[] {
 const routes:MigrationServerRoute[]=[],retired=new Set<string>();
 for(const domain of migrationServerDomains(graph,from,issue,contexts)){
  const source=sources.get(domain.root)!;
  source.set('/basePath',domain.basePath);
  if(domain.schemes.length)source.set('/schemes',domain.schemes);else source.remove('/schemes');
  for(const {use,schemes}of domain.operations){
   const output=sources.get(use.source.resource)!,pointer=output.current(use.source.pointer);
   if(pointer!==undefined){if(schemes.length)output.set(pointer+'/schemes',schemes);else output.remove(pointer+'/schemes');}
  }
  if(domain.host)source.set('/host',domain.host);else source.remove('/host');
  for(const scope of domain.retainedServers){
   const id=scope.resource+'#'+scope.pointer;if(retired.has(id))continue;retired.add(id);
   const output=sources.get(scope.resource)!,pointer=output.current(scope.pointer);
   if(pointer!==undefined&&output.doc.dataNode(pointer))owners.retainNativeHistory(scope,output,pointer,'server_choices',domain.graph);
  }
  routes.push(...domain.routes);
 }
 return routes;
}
