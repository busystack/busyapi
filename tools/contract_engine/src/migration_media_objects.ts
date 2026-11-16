import {escape,SourceError} from './document';
import {pointerFragment,type GraphScope,type GraphReference,type ReferenceGraph} from './reference_graph';
import type {SourceLocation,SourcePlan} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {migrationScopes,migrationScopeUses} from './migration_documents';
import {capturedRuntimeMedia} from './runtime_media_owner';
import {mediaTypes} from './media_types';
import {capturedMigrationOccurrence,migrationReferenceOccurrence,type MigrationOutputOccurrence} from './migration_occurrences';
import {migrationCapturedComments} from './migration_emission';

/** A view of canonical graph uses, not an ownership index. The definition's
 * schema/resource context and the entering native role are both necessary:
 * neither a MIME spelling nor the reusable definition alone identifies a use. */
export type MigrationMediaOccurrence=Readonly<{
 entry:string;use:GraphScope;definition:GraphScope;chain:readonly GraphScope[];
 context:GraphScope;mediaType:string;identity:string;
 schema?:GraphScope;itemSchema?:GraphScope;
 encoding:Readonly<{mode:'positional'|'named'|'default'|'inactive';
  named?:SourceLocation;prefix?:SourceLocation;tail?:SourceLocation}>;
}>;

export function migrationMediaDefinition(graph:ReferenceGraph,use:GraphScope):GraphScope {
 const at=capturedRuntimeMedia(graph)(use).source;
 return graph.scopeAs(at.resource,at.pointer,'media')!;
}

/** Record the already-resolved original adjacent edges, without assigning a
 * MIME use to a component declaration. The canonical media reader owns the
 * terminal/cycle admission; this is its bounded source-chain evidence. */
function mediaDeclarationChain(graph:ReferenceGraph,use:GraphScope,definition:GraphScope):readonly GraphScope[] {
 const chain=[use];let at=use;
 while(at.resource!==definition.resource||at.pointer!==definition.pointer){
  if(chain.length>=128)throw new SourceError('limit.migration.media-objects','Media occurrence chains exceed their captured bound');
  const edge=graph.referenceAs(at.resource,at.pointer,'$ref','media')!;
  at=graph.scopeAs(edge.targetResource!,edge.targetPointer!,'media')!;chain.push(at);
 }
 return Object.freeze(chain);
}

export function migrationMediaOccurrence(graph:ReferenceGraph,use:GraphScope):MigrationMediaOccurrence|undefined {
 if(use.kind==='media'&&/\/content\/[^/]+$/.test(use.pointer)){
  const captured=graph.scopeAs(use.resource,use.pointer,'media');if(!captured||!graph.isEntryUse(captured))return;
  const marker=use.pointer.lastIndexOf('/content/'),parent=use.pointer.slice(0,marker);
  const context=['request-body','response','parameter','header'].map(kind=>graph.scopeAs(use.resource,parent,kind)).find(Boolean);
  if(!context)return;
  const mediaType=use.pointer.slice(marker+9).replaceAll('~1','/').replaceAll('~0','~');
  const definition=migrationMediaDefinition(graph,use),chain=mediaDeclarationChain(graph,use,definition);
  const types=mediaTypes(mediaType),value=graph.docs.get(definition.resource)!.dataNode(definition.pointer)?.value;
  const field=(name:string):SourceLocation|undefined=>value?.[name]===undefined?undefined:{resource:definition.resource,pointer:definition.pointer+'/'+name};
  const named=field('encoding'),prefix=field('prefixEncoding'),tail=field('itemEncoding');
  const multipart=types.every(type=>type.type==='multipart'),form=types.every(type=>type.type==='application'&&type.subtype==='x-www-form-urlencoded');
  const mode=prefix||tail?multipart?'positional':'inactive':named?multipart||form?'named':'inactive':'default';
  const encoding:MigrationMediaOccurrence['encoding']={mode,named,prefix,tail};
  return {entry:graph.root,use,definition,chain,context,mediaType,encoding,
   identity:JSON.stringify([graph.root,use,context,definition,chain,types.map(type=>[type.type,type.subtype,[...type.parameters].sort()]),encoding]),
   schema:graph.scopeAs(definition.resource,definition.pointer+'/schema','schema'),
   itemSchema:graph.scopeAs(definition.resource,definition.pointer+'/itemSchema','schema')};
 }
}

export function* migrationMediaOccurrences(graph:ReferenceGraph):Generator<MigrationMediaOccurrence> {
 let work=0;
 for(const use of graph.entryScopes())if(use.kind==='media'){
  if(++work>200000)throw new SourceError('limit.migration.media-objects','Media occurrences exceed 200000 captured uses');
  const occurrence=migrationMediaOccurrence(graph,use);if(occurrence)yield occurrence;
 }
}

type MigrationMediaEnvelope=Extract<MigrationOutputOccurrence,{kind:'captured'|'mapping'}>;
export type MigrationMediaEnvelopeInput=MigrationMediaOccurrence|Readonly<{inactive:true;definition:GraphScope}>;
export type MigrationMediaEnvelopeOutput=Readonly<{
 occurrence:MigrationMediaEnvelope;chain:readonly GraphScope[];
 history:readonly Readonly<{source:SourceLocation;label:string}>[];
 association:Readonly<{context:ReferenceGraph;application:GraphScope;scope:GraphScope;complete:boolean}>;
 inlinedReferences:readonly Readonly<{context:ReferenceGraph;occurrence:MigrationMediaOccurrence;scope:GraphScope;
  reference:GraphReference;target:GraphScope;complete:boolean}>[];
 declarationReferences:readonly Readonly<{context:ReferenceGraph;declaration:GraphScope;chain:readonly GraphScope[];scope:GraphScope;
  reference:GraphReference;target:GraphScope;complete:boolean}>[];
}>;

/** One actual use receives its own Media envelope, while native children keep
 * their actual intended identities. Inactive delivery carries no MIME label or
 * invented binary/encoding evidence. The callback has already applied the
 * original terminal's qualified fields; this function only composes its CST. */
export function compileMigrationMediaEnvelope(context:ReferenceGraph,input:MigrationMediaEnvelopeInput,
 callbacks:Readonly<{native:(terminal:GraphScope,use?:MigrationMediaOccurrence)=>MigrationMediaEnvelope}>):MigrationMediaEnvelopeOutput {
 const active='inactive'in input?undefined:input,terminal=active?.definition??migrationMediaDefinition(context,input.definition),
  chain=active?.chain??mediaDeclarationChain(context,input.definition,terminal);
 const planned=callbacks.native(terminal,active);let work=0;
 const inspect=(depth:number)=>{if(++work>200000||depth>128)throw new SourceError('limit.migration.media-objects','Media envelope composition exceeds 200000 captured fields or 128 levels');};
 type Value=MigrationOutputOccurrence;
 const literal=(at:Value,depth:number):Value=>{
  inspect(depth);
  if(at.kind==='mapping')return {...at,fields:new Map([...at.fields].map(([name,child])=>[name,literal(child,depth+1)]))};
  if(at.kind==='array')return {...at,members:at.members.map(child=>literal(child,depth+1))};
  if(at.kind==='captured')return {...at,...(at.fields?{fields:new Map([...at.fields].map(([name,child])=>[name,literal(child,depth+1)]))}:{}),
   ...(at.members?{members:at.members.map(child=>literal(child,depth+1))}:{})};
  // Literal values and address expressions are immutable. Copy their output
  // occurrence, without following an address into a second asserting owner.
  return {...at};
 };
 const reference=(at:Value):Value=>at.kind==='reference'?{...at}:migrationReferenceOccurrence(at);
 const object=(at:Value,depth:number,select:(name:string,child:Value)=>Value|undefined):Value=>{
  inspect(depth);
  if(at.kind==='mapping')return {...at,fields:new Map([...at.fields].map(([name,child])=>{
   inspect(depth);return [name,select(name,child)??literal(child,depth+1)];
  }))};
  if(at.kind!=='captured'||at.document.dataNode(at.pointer)?.kind!=='object')return literal(at,depth);
  const fields=new Map<string,Value>();
  for(const name of new Set([...at.document.dataNode(at.pointer)!.children.keys(),...at.fields?.keys()??[]])){
   inspect(depth);if(at.omitted?.has(name))continue;
   const renamed=at.names?.get(name)??name;
   if(typeof renamed!=='string')throw new SourceError('migration.media.field','A Media or Encoding member cannot be a native address expression');
   const provided=at.fields?.get(name),node=at.document.dataNode(at.pointer+'/'+escape(name));
   if(!provided&&!node)continue;
   const child=provided??capturedMigrationOccurrence(at.document,at.pointer+'/'+escape(name),{context:at.context,scope:at.scope});
   const selected=select(renamed,child);
   if(selected)fields.set(name,selected);else if(provided)fields.set(name,literal(provided,depth+1));
  }
  return {...at,fields};
 };
 const nativeReference=(child:Value,kind:'schema'|'example'|'header'):Value=>{
  const target=child.kind==='captured'&&(child.scope?.pointer!==child.pointer||child.scope.kind!==kind)?
   {...child,scope:context.scopeAs(child.document.id,child.pointer,kind)??child.scope,nativeKind:kind}:child;
  return reference(target);
 };
 const nativeMap=(at:Value,depth:number,kind:'schema'|'example'|'header'):Value=>object(at,depth,(_name,child)=>nativeReference(child,kind));
 const encodingArray=(at:Value,depth:number):Value=>{
  inspect(depth);
  const members=at.kind==='array'?at.members:at.kind==='captured'?at.members??[...at.document.dataNode(at.pointer)!.children.keys()].map(index=>
   capturedMigrationOccurrence(at.document,at.pointer+'/'+index,{context:at.context,scope:context.scopeAs(at.document.id,at.pointer+'/'+index,'encoding')})):undefined;
  return members?{...at,members:members.map(member=>encoding(member,depth+1))} as Value:literal(at,depth);
 };
 const encoding=(at:Value,depth:number):Value=>object(at,depth,(name,child)=>
  name==='headers'?nativeMap(child,depth+1,'header'):name==='encoding'?object(child,depth+1,(_name,member)=>encoding(member,depth+2)):
  name==='prefixEncoding'?encodingArray(child,depth+1):name==='itemEncoding'?encoding(child,depth+1):undefined);
 let envelope=object(planned,0,(name,child)=>
  name==='schema'||name==='itemSchema'?nativeReference(child,'schema'):name==='examples'?nativeMap(child,1,'example'):
  name==='encoding'?object(child,1,(_name,member)=>encoding(member,2)):name==='prefixEncoding'?encodingArray(child,1):
  name==='itemEncoding'?encoding(child,1):undefined) as MigrationMediaEnvelope;
 const source=planned.kind==='captured'?planned:planned.origin;
 const complete=!planned.application&&source?.document===context.docs.get(terminal.resource)&&source.pointer===terminal.pointer&&
  source.context===context&&source.scope===terminal&&(planned.kind!=='mapping'||planned.origin?.complete!==false);
 const application=active?.use??input.definition;
 if(application!==terminal){
  envelope={...envelope,application:planned.application??{identity:JSON.stringify(active?['media-envelope',active.identity]:['media-declaration',context.root,application.resource,application.pointer])},
   origins:[...planned.origins??[],{document:context.docs.get(application.resource)!,pointer:application.pointer,context,scope:application,complete}]};
 }
 const history:MigrationMediaEnvelopeOutput['history'][number][]=[],inlinedReferences:MigrationMediaEnvelopeOutput['inlinedReferences'][number][]=[],
  declarationReferences:MigrationMediaEnvelopeOutput['declarationReferences'][number][]=[];
 for(let index=0;index<chain.length-1;index++){
  inspect(0);const scope=chain[index],document=context.docs.get(scope.resource)!;
  // Media Type Objects have no summary/description fields. Reference
  // annotations are kept as original history/rendered documentation, never
  // promoted into an inapplicable terminal field by generic modern rules.
  if(document.dataNode(scope.pointer)!.children.size>1||migrationCapturedComments(document,scope.pointer).length)
   history.push(Object.freeze({source:scope,label:'media_reference'}));
  const reference=context.referenceAs(scope.resource,scope.pointer,'$ref','media')!,target=chain[index+1];
  if(active)inlinedReferences.push(Object.freeze({context,occurrence:active,scope,reference,target,complete}));
  else declarationReferences.push(Object.freeze({context,declaration:input.definition,chain,scope,reference,target,complete}));
 }
 return Object.freeze({occurrence:envelope,chain,history:Object.freeze(history),inlinedReferences:Object.freeze(inlinedReferences),declarationReferences:Object.freeze(declarationReferences),
  association:Object.freeze({context,application,scope:terminal,complete})});
}

/** Envelope copies have newly generated child uses. Their definitions stay at
 * the canonical material owner, including identified schema resources and
 * nested Encoding Headers. Literal examples are copied by the CST unchanged. */
function referenceMediaChildren(source:SourcePlan,pointer:string,target:SourceLocation):void {
 const reference=(suffix:string)=>{
  const at=pointer+suffix;if(!source.doc.dataNode(at))return;
  for(const locations of source.originSets())for(const candidate of [...locations])
   if(candidate===at||candidate.startsWith(at+'/'))locations.delete(candidate);
  source.set(at,{$ref:target.resource+pointerFragment(target.pointer+suffix)});
  source.origins.set(at,new Set([at]));source.origins.set(at+'/$ref',new Set([at+'/$ref']));
 };
 for(const name of ['schema','itemSchema'])reference('/'+name);
 for(const name of source.doc.dataNode(pointer+'/examples')?.children.keys()??[])reference('/examples/'+escape(name));
 const headers=(at:string,suffix:string,depth=0):void=>{
  if(depth>=32)throw new SourceError('limit.migration.media-objects','Nested Encoding headers exceed 32 levels');
  for(const name of source.doc.dataNode(at+'/headers')?.children.keys()??[])reference(suffix+'/headers/'+escape(name));
  for(const name of source.doc.dataNode(at+'/encoding')?.children.keys()??[])headers(at+'/encoding/'+escape(name),suffix+'/encoding/'+escape(name),depth+1);
  for(const name of source.doc.dataNode(at+'/prefixEncoding')?.children.keys()??[])headers(at+'/prefixEncoding/'+name,suffix+'/prefixEncoding/'+name,depth+1);
  if(source.doc.dataNode(at+'/itemEncoding'))headers(at+'/itemEncoding',suffix+'/itemEncoding',depth+1);
 };
 headers(pointer,'');
}

/** External definitions otherwise lose their native entering edge when the
 * last Media Type reference materializes. Retain that neutral interpretation
 * in a standard component before rebuilding the graph. Children continue to
 * own their original URI resources; only the envelope acquires this holder. */
function retainMediaDefinition(scope:GraphScope,graphs:readonly ReferenceGraph[],sources:Map<string,SourcePlan>,
 owners:MigrationSchemaOwners,coordinates:(source:SourcePlan,pointer:string)=>void):void {
 if(/^\/components\/mediaTypes\/[^/]+$/.test(scope.pointer)||graphs.some(graph=>migrationMediaOccurrence(graph,scope)))return;
 const contexts=graphs.filter(graph=>{
  const captured=graph.scopeAs(scope.resource,scope.pointer,'media');
  return captured&&graph.isEntryUse(captured)&&JSON.stringify(captured)===JSON.stringify(scope);
 });
 const graph=contexts.filter(graph=>graph.specifications.get(graph.root)?.family==='3.2').sort((a,b)=>a.root.localeCompare(b.root))[0];
 if(!graph)throw new SourceError('migration.media.definition-owner','A reusable Media Type definition has no compatible captured entry holder');
 const retained=owners.roleOwners(scope);
 if(retained.length>1)throw new SourceError('migration.owners.ambiguous-use','The neutral Media Type definition needs one captured material owner');
 let destination=retained[0]?.location;
 if(!destination){
  const input=owners.uniqueLocation(scope),output=sources.get(graph.root)!;
  destination=owners.allocate(output,'/components/mediaTypes','media_definition',JSON.stringify([scope,graph.root]));
  owners.admit(output,8);output.copy(input.source.fork(),input.location.pointer,destination.pointer,true);
  referenceMediaChildren(output,destination.pointer,input.location);
  coordinates(output,destination.pointer);
  output.presentationChanges.push(destination.pointer);
 }
 for(const context of contexts)owners.rememberEntry(context.root,scope,destination);
 owners.rememberRole(graph.root,scope,destination);
}

/** Aggregate inventory for reference chains. Certificates use the individual
 * occurrence view above; CST copy provenance is never a media applicability
 * edge after references have been materialized. */
export function migrationMediaTypes(graphs:readonly ReferenceGraph[]):ReadonlyMap<string,ReadonlySet<string>> {
 const result=new Map<string,Set<string>>();let work=0;
 for(const graph of graphs){
  const capture=capturedRuntimeMedia(graph);
  for(const scope of graph.entryScopes())if(scope.kind==='media'&&/\/content\/[^/]+$/.test(scope.pointer)){
   if(++work>200000)throw new SourceError('limit.migration.media-objects','Media format ownership exceeds 200000 captured uses');
   const name=scope.pointer.slice(scope.pointer.lastIndexOf('/')+1).replaceAll('~1','/').replaceAll('~0','~');
   // Every alias in the captured chain owns this occurrence's media context,
   // including definitions whose only consumers live in a different entry.
   const terminal=capture(scope).source,chain=[scope];let at=scope;
   while(at.resource!==terminal.resource||at.pointer!==terminal.pointer){
    if(++work>200000||chain.length>=128)throw new SourceError('limit.migration.media-objects','Media format ownership exceeds its captured reference bound');
    const edge=graph.referenceAs(at.resource,at.pointer,'$ref','media')!;
    at=graph.scopeAs(edge.targetResource!,edge.targetPointer!,'media')!;chain.push(at);
   }
   for(const at of chain){
    const key=JSON.stringify([at.resource,at.pointer]),types=result.get(key)??new Set<string>();types.add(name);result.set(key,types);
   }
  }
 }
 return result;
}

/** Only 3.2 Media Type slots accept Reference Objects. Materialize those
 * envelopes while keeping their schemas, Examples and Headers independently
 * referenced. Copying identified schemas into every use would duplicate URI
 * resources and turn independent consumers into aliases of new identities. */
export function materializeMediaReferences(graphs:readonly ReferenceGraph[],sources:Map<string,SourcePlan>,
 families:readonly string[],target:string,owners:MigrationSchemaOwners,issue:MigrationIssue):boolean {
 if(target==='3.2'||!families.includes('3.2'))return false;
 const captured=new Map([...sources].map(([id,source])=>[id,source.fork()]));let changed=false,work=0,fieldWork=0;
 const coordinates=(source:SourcePlan,pointer:string)=>{
  source.doc.dataJson(pointer,(_node,at)=>{
   if(++fieldWork>200000)throw new SourceError('limit.migration.media-objects','Media occurrence provenance exceeds 200000 captured fields');
   if(!source.origins.has(at))source.origins.set(at,new Set([at]));return undefined;
  });
 };
 const contexts:{source:SourcePlan;pointer:string;aliases:GraphScope[]}[]=[];
 for(const {graph,scope}of migrationScopeUses(graphs)){
  if(scope.family!=='3.2'||scope.kind!=='media')continue;
  if(!graph.referenceAs(scope.resource,scope.pointer,'$ref','media'))continue;
  let terminal:GraphScope|undefined=scope;const seen=new Set<string>(),chain:GraphScope[]=[];
  while(terminal){
   if(++work>50000)throw new SourceError('limit.migration.media-objects','Media reference materialization exceeds 50000 captured states');
   const key=terminal.resource+'#'+terminal.pointer;
   if(seen.has(key)||seen.size>=128){terminal=undefined;break;}seen.add(key);chain.push(terminal);
   const ref=graph.referenceAs(terminal.resource,terminal.pointer,'$ref','media');if(!ref)break;
   terminal=ref.resolution==='resolved'?graph.scopeAs(ref.targetResource!,ref.targetPointer!,'media'):undefined;
  }
  if(!terminal){issue(scope,'migration.media.reference','No bounded concrete Media Type Object terminates this reference chain','source-incomplete');continue;}
  retainMediaDefinition(terminal,graphs,sources,owners,coordinates);
  const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);
  if(pointer===undefined){issue(scope,'migration.media.owner','The captured media use has no surviving material owner','unavailable-proof');continue;}
  const input=captured.get(terminal.resource)!,from=input.current(terminal.pointer);
  if(from===undefined){issue(terminal,'migration.media.owner','The captured media definition has no surviving material owner','unavailable-proof');continue;}
  owners.retainNativeHistory(scope,source,pointer,'media_reference',graph);
  // The alias retains its own identity; the historical Reference Object's
  // root is not an additional live Media Type target.
  for(const output of sources.values()){
   const locations=scope.resource===output.original.id?output.origins.get(scope.pointer):output.foreignOrigins.get(scope.resource+'#'+scope.pointer);
   locations?.clear();
  }
  owners.admit(source,8);source.copy(input,from,pointer,true);
  referenceMediaChildren(source,pointer,terminal);
  // The terminal envelope keeps its canonical owner. In particular an
  // independently referenced content entry must not inherit this consumer's
  // media interpretation through root copy provenance. Child/literal field
  // provenance remains available for ordinary reference and exact-data repair.
  for(const locations of source.originSets())locations.delete(pointer);
  // The copied envelope is a new semantic occurrence. Its local Encoding
  // fields need conversion coordinates as well as their original provenance.
  // Child definitions above remain neutral references, so no schema identity
  // is duplicated and no literal $ref is interpreted as a graph connection.
  coordinates(source,pointer);
  const origins=source.original.id===scope.resource?source.origins:source.foreignOrigins;
  origins.set(source.original.id===scope.resource?scope.pointer:scope.resource+'#'+scope.pointer,new Set([pointer]));
  retainMediaDefinition(scope,graphs,sources,owners,coordinates);
  contexts.push({source,pointer,aliases:chain.slice(1,-1)});
  changed=true;
 }
 // Intermediate aliases were not copied as definitions. Bind their envelope
 // provenance to each actual material occurrence after all Reference Objects
 // have retired, so retiring an alias's own old root cannot erase its uses.
 // Children keep their canonical targets and do not acquire alias identities.
 for(const {source,pointer,aliases}of contexts)for(const alias of aliases){
  if(++work>50000)throw new SourceError('limit.migration.media-objects','Media alias context retention exceeds 50000 captured states');
  // A content entry is already an independently selected occurrence, even
  // when another entry happens to use it as a forwarding alias.
  if(/\/content\/[^/]+$/.test(alias.pointer))continue;
  const input=captured.get(alias.resource)!,from=input.current(alias.pointer);
  if(from===undefined){issue(alias,'migration.media.owner','The captured media alias has no surviving material owner','unavailable-proof');continue;}
  source.associate(input,from,pointer);
 }
 return changed;
}
