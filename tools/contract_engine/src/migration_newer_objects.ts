import {escape,SourceError} from './document';
import type {ReferenceGraph,GraphScope,GraphReference} from './reference_graph';
import type {SourceLocation,SourcePlan} from './source_plan';
import type {MigrationIssue} from './migration_schema';
import type {MigrationSchemaOwners} from './migration_schema_owners';
import {migrationScopes,migrationScopeUses} from './migration_documents';
import {MigrationSchemaProofs} from './migration_schema_proofs';
import {FiniteMigrationDomain} from './migration_finite_domain';
import {SchemaPropertyRequirements} from './schema_property_requirements';
import {runtimeMediaKind} from './runtime_media';
import {migrationMediaTypes,type MigrationMediaOccurrence} from './migration_media_objects';
import {PositionalEncodingEquivalence,type PositionalEncodingProof} from './migration_positional_encoding';
import {NamedMultipartEquivalence,type NamedMultipartProof} from './migration_named_multipart';

type Preserve=Readonly<{scope:GraphScope;layout:'array-item'|'response-header'}>;
export type MigrationNewerNative=Readonly<{
 context:ReferenceGraph;scope:GraphScope;retired:readonly SourceLocation[];
 values:readonly Readonly<{source:SourceLocation;value:unknown}>[];preserve:readonly Preserve[];
}>;
export type MigrationNewerXml=Readonly<{
 context:ReferenceGraph;scope:GraphScope;schema:GraphScope;retireOnly:boolean;
 attribute?:boolean;wrapped?:boolean;arrayType?:true;
}>;
export type MigrationNewerDiscriminator=Readonly<{
 context:ReferenceGraph;scope:GraphScope;fallback:SourceLocation;reference?:GraphReference;target?:GraphScope;
 names:readonly string[];explicitNames:readonly string[];
}>;
export type MigrationNewerEncoding=Readonly<{
 source:SourceLocation;empty:boolean;inactive:boolean;positional?:PositionalEncodingProof;preserve:readonly Preserve[];
}>;
export type MigrationNewerMedia=Readonly<{
 context:ReferenceGraph;scope:GraphScope;occurrence?:MigrationMediaOccurrence;types:readonly string[];
 item?:Readonly<{mode:'inactive'|'sequence';schema?:GraphScope;item:GraphScope}>;
 named?:NamedMultipartProof&Readonly<{qualifiedTarget:string}>;encoding:readonly MigrationNewerEncoding[];
}>;
export type MigrationNewerObjectsPlan=Readonly<{
 native:readonly MigrationNewerNative[];xml:readonly MigrationNewerXml[];
 discriminators:readonly MigrationNewerDiscriminator[];media:readonly MigrationNewerMedia[];
 pathItems:readonly Readonly<{context:ReferenceGraph;scope:GraphScope}>[];
}>;
const key=(scope:SourceLocation)=>JSON.stringify([scope.resource,scope.pointer]);
const field=(scope:SourceLocation,name:string):SourceLocation=>Object.freeze({resource:scope.resource,pointer:scope.pointer+'/'+escape(name)});
const inside=(scope:SourceLocation,parent:SourceLocation)=>scope.resource===parent.resource&&scope.pointer.startsWith(parent.pointer+'/');

/** Native applicability is qualified against original entry uses. The final
 * compiler consumes these facts without materializing media aliases, moving
 * children, or creating temporary holders to rediscover their coordinates. */
export function planNewerObjects(graphs:readonly ReferenceGraph[],families:readonly string[],target:string,
 inventory:ReadonlyMap<ReferenceGraph,readonly MigrationMediaOccurrence[]>,issue:MigrationIssue):MigrationNewerObjectsPlan {
 const native:MigrationNewerNative[]=[],xml:MigrationNewerXml[]=[],discriminators:MigrationNewerDiscriminator[]=[],media:MigrationNewerMedia[]=[],pathItems:MigrationNewerObjectsPlan['pathItems'][number][]=[];
 let work=0;
 for(const graph of graphs){
  const scopes=[...graph.entryScopes()];
  for(const scope of scopes){
   if(!families.includes(scope.family))continue;
   if(target==='3.0'&&scope.kind==='path-item'&&/^\/components\/pathItems\/[^/]+$/.test(scope.pointer))
    pathItems.push(Object.freeze({context:graph,scope}));
   const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
   if(!value||typeof value!=='object')continue;
   const retired:SourceLocation[]=[],values:{source:SourceLocation;value:unknown}[]=[],preserve:Preserve[]=[];
   const retire=(name:string)=>{
    const source=field(scope,name),schema=graph.scopeAs(source.resource,source.pointer,'schema');retired.push(source);
    if(schema&&graph.isEntryUse(schema))preserve.push(Object.freeze({scope:schema,layout:'array-item'}));
   };
   if(scope.kind==='root'&&['2.0','3.0'].includes(target)){
    if(!Object.hasOwn(value,'paths'))values.push({source:field(scope,'paths'),value:{}});
    if(Object.hasOwn(value,'webhooks')){
     if(Object.keys(value.webhooks).length)issue(field(scope,'webhooks'),'migration.webhooks','The target has no independent Webhook entry category; callback or ordinary route placement would change invocation semantics','target-representation');
     else retire('webhooks');
    }
   }
   if(['2.0','3.0'].includes(target)&&['3.1','3.2'].includes(scope.family)){
    if(scope.kind==='info'&&Object.hasOwn(value,'summary')){
     if(value.summary===value.title)retire('summary');
     else issue(field(scope,'summary'),'migration.info.summary','The target Info Object has no separate display summary','target-representation');
    }
    if(scope.kind==='license'&&Object.hasOwn(value,'identifier'))issue(field(scope,'identifier'),'migration.license.identifier','The target License Object has no SPDX identifier field; no captured equivalent license URL is established','unavailable-proof');
   }
   if(scope.family==='3.2'&&target!=='3.2'){
    if(scope.kind==='path-item'&&Object.hasOwn(value,'additionalOperations')){
     if(Object.keys(value.additionalOperations).length)issue(field(scope,'additionalOperations'),'migration.operation.additional','The older target has no slot for these case-sensitive additional HTTP methods','target-representation');
     else retire('additionalOperations');
    }
    if(scope.kind==='server'&&Object.hasOwn(value,'name'))issue(field(scope,'name'),'migration.server.name',
     'The older Server representation has no independently named Server choice; a description cannot preserve that label field','target-representation');
    if(scope.kind==='tag'){
     if(Object.hasOwn(value,'summary')){
      if(value.summary===value.name)retire('summary');
      else issue(field(scope,'summary'),'migration.tag.summary','The target has no separate Tag display summary; changing the tag name would change its implicit operation connections','target-representation');
     }
     for(const name of ['kind','parent'])if(Object.hasOwn(value,name))issue(field(scope,name),'migration.tag.'+name,
      name==='parent'?'The target has no standard Tag parent relationship':'The target has no machine-readable Tag kind category','target-representation');
    }
    if(scope.kind==='xml'&&Object.hasOwn(value,'nodeType')){
     const parent=graph.scopeAs(scope.resource,scope.pointer.slice(0,-4),'schema');
     const proofs=new MigrationSchemaProofs(graph);
     if(!parent)issue(field(scope,'nodeType'),'migration.xml.owner','No captured Schema Object establishes XML node applicability','unavailable-proof');
     else if(proofs.validationConstant(parent)===false){
      retire('nodeType');xml.push(Object.freeze({context:graph,scope,schema:parent,retireOnly:true}));
     }else{
      const domains=proofs.domains(parent),array=domains.size===1&&domains.has('array'),nonArray=!domains.has('array');
      if(value.nodeType==='attribute'&&nonArray&&!domains.has('object')||value.nodeType==='element'&&(array||nonArray)||value.nodeType==='none'&&array){
       retire('nodeType');xml.push(Object.freeze({context:graph,scope,schema:parent,retireOnly:false,
        attribute:value.nodeType==='attribute',...(array?{wrapped:value.nodeType==='element',arrayType:true as const}:{})}));
      }else issue(field(scope,'nodeType'),'migration.xml.node-type',
       ['text','cdata'].includes(value.nodeType)?'The older XML Object cannot model a distinct text or CDATA node':
       value.nodeType==='none'?'No older XML field removes this non-array node while retaining its children':
       'The array-versus-element domain is not established for this XML wrapping instruction',
       ['text','cdata','none'].includes(value.nodeType)?'target-representation':'unavailable-proof');
     }
    }
    if(scope.kind==='discriminator'&&Object.hasOwn(value,'defaultMapping')){
     const parent=graph.scopeAs(scope.resource,scope.pointer.slice(0,-14),'schema');let names:readonly string[]|undefined;
     if(parent&&new SchemaPropertyRequirements(graph).requires(parent,value.propertyName)){
      const proofs=new MigrationSchemaProofs(graph),finite=new FiniteMigrationDomain(graph);
      for(const part of proofs.conjuncts(parent)){
       const property=graph.scopeAs(part.resource,part.pointer+'/properties/'+escape(value.propertyName),'schema'),domain=property&&finite.values(property);
       if(domain){const parsed=domain.map(raw=>JSON.parse(raw) as unknown);if(parsed.every((name):name is string=>typeof name==='string')){names=Object.freeze(parsed);break;}}
      }
     }
     if(names){
      const reference=graph.referenceAs(scope.resource,scope.pointer,'defaultMapping','schema');
      const explicitNames=names.filter(name=>!Object.hasOwn(value.mapping??{},name)&&!graph.docs.get(graph.root)!.dataNode('/components/schemas/'+escape(name)));
      discriminators.push(Object.freeze({context:graph,scope,fallback:field(scope,'defaultMapping'),reference,
       target:reference?.resolution==='resolved'?graph.scopeAs(reference.targetResource!,reference.targetPointer!,'schema'):undefined,names,explicitNames:Object.freeze(explicitNames)}));
     }else issue(field(scope,'defaultMapping'),'migration.discriminator.fallback','The older Discriminator Object has no fallback mapping for absent or unmapped values; no exhaustive inactive-fallback certificate was established','unavailable-proof');
    }
    if(scope.kind==='security'){
     if(Object.hasOwn(value,'deprecated')){
      if(value.deprecated===false)retire('deprecated');
      else issue(field(scope,'deprecated'),'migration.security.deprecated','The older Security Scheme Object has no standard deprecation instruction','target-representation');
     }
     if(Object.hasOwn(value,'oauth2MetadataUrl'))issue(field(scope,'oauth2MetadataUrl'),'migration.security.metadata','The older Security Scheme Object cannot retain OAuth authorization-server metadata discovery','target-representation');
    }
    if(scope.kind==='oauth-flows'&&Object.hasOwn(value,'deviceAuthorization'))issue(field(scope,'deviceAuthorization'),'migration.security.device-authorization','The older OAuth Flows Object has no device authorization grant','target-representation');
   }
   if(retired.length||values.length)native.push(Object.freeze({context:graph,scope,retired:Object.freeze(retired),values:Object.freeze(values.map(value=>Object.freeze(value))),preserve:Object.freeze(preserve)}));
  }
  if(target==='3.2'||!families.includes('3.2'))continue;
  const encodings=scopes.filter(scope=>scope.family==='3.2'&&scope.kind==='encoding');
  const nested=new Map<string,GraphScope[]>(),coveredMedia=new Set<string>(),coveredEncoding=new Set<string>();
  for(const scope of encodings){
   let pointer=scope.pointer.slice(0,scope.pointer.lastIndexOf('/'));
   while(pointer){
    const parent=graph.scopeAs(scope.resource,pointer,'media');
    if(parent){const identity=key(parent),children=nested.get(identity)??[];children.push(scope);nested.set(identity,children);break;}
    pointer=pointer.slice(0,pointer.lastIndexOf('/'));
   }
  }
  const preserveChildren=(source:SourceLocation)=>{
   const children=scopes.filter(child=>inside(child,source)),preserved:Preserve[]=[];
   const headers=children.filter(child=>child.kind==='header');
   const headerRoots=headers.filter(child=>!headers.some(parent=>parent!==child&&inside(child,parent)));
   work+=children.length;
   if(work>200000)throw new SourceError('limit.migration.media-objects','Inactive encoding ownership exceeds 200000 captured descendants');
   for(const child of headerRoots)preserved.push(Object.freeze({scope:child,layout:'response-header'}));
   const schemas=children.filter(child=>child.kind==='schema'&&!headerRoots.some(header=>key(child)===key(header)||inside(child,header)));
   for(const child of schemas)if(!schemas.some(parent=>parent!==child&&inside(child,parent)))preserved.push(Object.freeze({scope:child,layout:'array-item'}));
   return Object.freeze(preserved);
  };
  const planMedia=(scope:GraphScope,types:readonly string[],occurrence?:MigrationMediaOccurrence)=>{
   const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;if(!value||typeof value!=='object')return;
   const qualifiedTarget=target==='2.0'?'3.1':target;
   const named=scope.kind==='media'&&['3.0','3.1'].includes(qualifiedTarget)&&(value.prefixEncoding!==undefined||value.itemEncoding!==undefined)&&
    types.some(type=>type.split(';')[0].trim().toLowerCase()==='multipart/form-data')?
    Object.freeze({...new NamedMultipartEquivalence(graph).prove(occurrence?.use??scope,types,qualifiedTarget),qualifiedTarget}):undefined;
   let item:MigrationNewerMedia['item'];
   if(scope.kind==='media'&&Object.hasOwn(value,'itemSchema')&&!named?.certificate){
    const itemScope=graph.scopeAs(scope.resource,scope.pointer+'/itemSchema','schema'),kinds=types.map(type=>runtimeMediaKind(type));
    if(!itemScope){issue(field(scope,'itemSchema'),'migration.media.item-owner','No captured item Schema Object is available','unavailable-proof');return;}
    if(!types.length||types.every((type,index)=>!type.includes('*')&&['json','text'].includes(kinds[index])))item={mode:'inactive',item:itemScope};
    else if(kinds.some((kind,index)=>!['json-lines','json-sequence','event-stream'].includes(kind)&&!types[index].split(';')[0].trim().toLowerCase().startsWith('multipart/'))){
     issue(field(scope,'itemSchema'),'migration.media.item-model','No captured sequential media model establishes an equivalent older whole-content array schema for this item constraint','unavailable-proof');return;
    }else item={mode:'sequence',schema:graph.scopeAs(scope.resource,scope.pointer+'/schema','schema'),item:itemScope};
   }
   if(scope.kind==='media'&&types.some(type=>type.includes('*'))&&(value.prefixEncoding!==undefined||value.itemEncoding!==undefined)){
    issue(scope,'migration.encoding.media-context','A media range does not establish one positional multipart interpretation','unavailable-proof');return;
   }
   const inactiveMedia=scope.kind==='media'&&(!types.length||types.every(type=>!type.includes('*')&&!type.split(';')[0].trim().toLowerCase().startsWith('multipart/')&&type.split(';')[0].trim().toLowerCase()!=='application/x-www-form-urlencoded'));
   const encoding:MigrationNewerEncoding[]=[];
   for(const name of ['prefixEncoding','itemEncoding',...(scope.kind==='encoding'||inactiveMedia?['encoding']:[])])if(Object.hasOwn(value,name)){
    if(named?.certificate&&(name==='prefixEncoding'||name==='itemEncoding'))continue;
    const rules=name==='prefixEncoding'?value[name]:name==='encoding'?Object.values(value[name]):[value[name]];
    const empty=rules.every((rule:unknown)=>rule!==null&&typeof rule==='object'&&Object.keys(rule).length===0);
    const inactive=inactiveMedia||types.length>0&&types.every(type=>!type.split(';')[0].trim().toLowerCase().startsWith('multipart/')&&!type.includes('*'));
    const defaultModel=scope.kind==='media'&&(value.schema!==undefined||value.itemSchema!==undefined);
    const positional=scope.kind==='media'&&(name==='prefixEncoding'||name==='itemEncoding')&&(!empty||defaultModel)&&!inactive?
     new PositionalEncodingEquivalence(graph).prove(scope,name,types,target,occurrence?.use??scope):undefined;
    if(empty&&!defaultModel||inactive||positional?.equivalent){
     const source=field(scope,name),preserve=(inactive||positional?.equivalent)&&!empty?preserveChildren(source):Object.freeze([]);
     encoding.push(Object.freeze({source,empty,inactive,positional,preserve}));
    }else issue(field(scope,name),'migration.encoding.'+name,named?.reason??positional?.reason??'No captured part-shape certificate maps these positional or nested encoding instructions into the older named Encoding representation',named?.classification??positional?.classification??'unavailable-proof');
   }
   if(item||named||encoding.length)media.push(Object.freeze({context:graph,scope,occurrence,types:Object.freeze([...types]),...(item?{item:Object.freeze(item)}:{}),named,encoding:Object.freeze(encoding)}));
  };
  for(const occurrence of inventory.get(graph)!){
   if(occurrence.definition.family!=='3.2')continue;
   coveredMedia.add(key(occurrence.definition));planMedia(occurrence.definition,[occurrence.mediaType],occurrence);
   for(const scope of nested.get(key(occurrence.definition))??[]){
    coveredEncoding.add(key(scope));const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
    planMedia(scope,typeof value.contentType==='string'?value.contentType.split(',').map((type:string)=>type.trim()):[],occurrence);
   }
  }
  for(const scope of scopes)if(scope.family==='3.2'&&scope.kind==='media'&&!coveredMedia.has(key(scope)))planMedia(scope,[]);
  for(const scope of encodings)if(!coveredEncoding.has(key(scope))){
   const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)!.value;
   planMedia(scope,typeof value.contentType==='string'?value.contentType.split(',').map((type:string)=>type.trim()):[]);
  }
 }
 return Object.freeze({native:Object.freeze(native),xml:Object.freeze(xml),discriminators:Object.freeze(discriminators),media:Object.freeze(media),pathItems:Object.freeze(pathItems)});
}

/** Versioned native fields use captured roles and the existing material/CST
 * owners. Retire redundant native flags directly; actual alias/literal and
 * semantic consumers keep their captured owners. Active instructions require
 * a standard target owner preserving their behavior. */
export function migrateNewerObjects(graphs:readonly ReferenceGraph[],sources:Map<string,SourcePlan>,
 families:readonly string[],target:string,owners:MigrationSchemaOwners,issue:MigrationIssue):void {
 // Media references have already been materialized. Only the actual content
 // key owns applicability; copy provenance must not pool other consumers back
 // into the canonical, now unbound definition.
 const mediaTypes=migrationMediaTypes(graphs);let work=0;
 for(const {graph,scope}of migrationScopeUses(graphs)){
  if(!families.includes(scope.family))continue;
  const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
  const materials=owners.materialLocations(scope).filter(material=>material.source.doc.dataNode(material.location.pointer)&&!owners.retainedValue(material.location));
  const material=materials.find(material=>material.location.resource===scope.resource&&material.location.pointer===scope.pointer)??(materials.length===1?materials[0]:undefined);
  if(!material||!value||typeof value!=='object')continue;
  const {source,location:{pointer}}=material;
  const field=(name:string)=>({...scope,pointer:scope.pointer+'/'+escape(name)});
  // 3.1/3.2 can be component-only descriptions. Earlier roots require Paths;
  // an empty map preserves their empty executable-route set.
  if(scope.kind==='root'&&['2.0','3.0'].includes(target)&&!source.doc.dataNode(pointer+'/paths'))source.set(pointer+'/paths',{});
  if(scope.kind==='root'&&['2.0','3.0'].includes(target)&&Object.hasOwn(value,'webhooks')){
   if(Object.keys(value.webhooks).length)issue(field('webhooks'),'migration.webhooks','The target has no independent Webhook entry category; callback or ordinary route placement would change invocation semantics','target-representation');
   else owners.retireNativeField(field('webhooks'),source,pointer+'/webhooks',graph);
  }
  if(['2.0','3.0'].includes(target)&&['3.1','3.2'].includes(scope.family)){
   if(scope.kind==='info'&&Object.hasOwn(value,'summary')){
    if(value.summary===value.title)owners.retireNativeField(field('summary'),source,pointer+'/summary',graph);
    else issue(field('summary'),'migration.info.summary','The target Info Object has no separate display summary','target-representation');
   }
   if(scope.kind==='license'&&Object.hasOwn(value,'identifier'))issue(field('identifier'),'migration.license.identifier','The target License Object has no SPDX identifier field; no captured equivalent license URL is established','unavailable-proof');
  }
  if(scope.family!=='3.2'||target==='3.2')continue;
  if(scope.kind==='path-item'&&Object.hasOwn(value,'additionalOperations')){
   if(Object.keys(value.additionalOperations).length)issue(field('additionalOperations'),'migration.operation.additional','The older target has no slot for these case-sensitive additional HTTP methods','target-representation');
   else owners.retireNativeField(field('additionalOperations'),source,pointer+'/additionalOperations',graph);
  }
  if(scope.kind==='server'&&Object.hasOwn(value,'name'))issue(field('name'),'migration.server.name',
   'The older Server representation has no independently named Server choice; a description cannot preserve that label field','target-representation');
  if(scope.kind==='tag'){
   if(Object.hasOwn(value,'summary')){
    // Older tag viewers already display the unchanged tag name. No rename is
    // allowed: operation tags and implicit connections use that identity.
    if(value.summary===value.name)owners.retireNativeField(field('summary'),source,pointer+'/summary',graph);
    else issue(field('summary'),'migration.tag.summary','The target has no separate Tag display summary; changing the tag name would change its implicit operation connections','target-representation');
   }
   for(const name of ['kind','parent'])if(Object.hasOwn(value,name))issue(field(name),'migration.tag.'+name,
    name==='parent'?'The target has no standard Tag parent relationship':'The target has no machine-readable Tag kind category','target-representation');
  }
  if(scope.kind==='xml'&&Object.hasOwn(value,'nodeType')){
   const parent=graph.scopeAs(scope.resource,scope.pointer.slice(0,-4),'schema');
   if(!parent){issue(field('nodeType'),'migration.xml.owner','No captured Schema Object establishes XML node applicability','unavailable-proof');continue;}
   const proofs=new MigrationSchemaProofs(graph);
   if(proofs.validationConstant(parent)===false){owners.retireNativeField(field('nodeType'),source,pointer+'/nodeType',graph);continue;}
   const domains=proofs.domains(parent),array=domains.size===1&&domains.has('array'),nonArray=!domains.has('array');
   if(value.nodeType==='attribute'&&nonArray&&!domains.has('object')||value.nodeType==='element'&&(array||nonArray)||value.nodeType==='none'&&array){
    const nodeType=value.nodeType;owners.retireNativeField(field('nodeType'),source,pointer+'/nodeType',graph);
    source.set(pointer+'/attribute',nodeType==='attribute');
    if(array){
     // Older XML wrapping takes effect alongside a literal type: array. A
     // captured conjunction/reference or singleton type union can establish
     // that same domain without authoring this field. Materialize the already
     // proved assertion; merely setting wrapped would lose the instruction.
     const schemaPointer=pointer.slice(0,-'/xml'.length);
     if(source.doc.dataNode(schemaPointer+'/type')?.value!=='array')
      source.set(schemaPointer+'/type','array');
     source.set(pointer+'/wrapped',nodeType==='element');
    }
   }else issue(field('nodeType'),'migration.xml.node-type',
    ['text','cdata'].includes(value.nodeType)?'The older XML Object cannot model a distinct text or CDATA node':
    value.nodeType==='none'?'No older XML field removes this non-array node while retaining its children':
    'The array-versus-element domain is not established for this XML wrapping instruction',
    ['text','cdata','none'].includes(value.nodeType)?'target-representation':'unavailable-proof');
  }
  if(scope.kind==='discriminator'&&Object.hasOwn(value,'defaultMapping')){
   const parent=graph.scopeAs(scope.resource,scope.pointer.slice(0,-14),'schema');
   let redundant=false,names:readonly string[]|undefined;
   if(parent&&new SchemaPropertyRequirements(graph).requires(parent,value.propertyName)){
    const proofs=new MigrationSchemaProofs(graph),finite=new FiniteMigrationDomain(graph);
    // A same-instance conjunct's finite property language is an exhaustive
    // superset. Every value must have an explicit dispatch mapping. This does
    // not add required/enum assertions or alter validation to disable fallback.
    for(const part of proofs.conjuncts(parent)){
     const property=graph.scopeAs(part.resource,part.pointer+'/properties/'+escape(value.propertyName),'schema');
     const values=property&&finite.values(property);
     if(values){
      const parsed=values.map(raw=>JSON.parse(raw) as unknown);
      if(parsed.every((name):name is string=>typeof name==='string')){names=parsed;break;}
     }
    }
   }
   if(names){
    // A finite required discriminant can replace active fallback dispatch by
    // explicit mappings for its unmapped values. Existing component-name
    // dispatch retains precedence in every captured entry namespace.
    const contexts=graphs.filter(context=>context.scopeAs(scope.resource,scope.pointer,'discriminator')?.family===scope.family);
    if(names.some(name=>!Object.hasOwn(value.mapping??{},name)&&
        new Set(contexts.map(context=>Boolean(context.docs.get(context.root)!.dataNode('/components/schemas/'+escape(name))))).size>1)){
     issue(field('defaultMapping'),'migration.discriminator.fallback-context','The finite fallback still has different implicit component-name dispatch across captured entries','unavailable-proof');continue;
    }
    for(const name of names)if(!Object.hasOwn(value.mapping??{},name)&&
        !contexts.some(context=>context.docs.get(context.root)!.dataNode('/components/schemas/'+escape(name))))
        source.copy(source,pointer+'/defaultMapping',pointer+'/mapping/'+escape(name),true);
    redundant=true;
   }
   if(redundant){
    // Keep the captured schema connection in an unreachable mapping entry.
    // Literal history alone would lose its independently referenced target.
    let name='_migrated_inactive_default',index=0;
    while(source.doc.dataNode(pointer+'/mapping/'+escape(name))||names?.includes(name))name='_migrated_inactive_default_'+(++index);
    source.move(pointer+'/defaultMapping',pointer+'/mapping/'+escape(name));
   }
   else issue(field('defaultMapping'),'migration.discriminator.fallback','The older Discriminator Object has no fallback mapping for absent or unmapped values; no exhaustive inactive-fallback certificate was established','unavailable-proof');
  }
  if(scope.kind==='security'){
   if(Object.hasOwn(value,'deprecated')){
    if(value.deprecated===false)owners.retireNativeField(field('deprecated'),source,pointer+'/deprecated',graph);
    else issue(field('deprecated'),'migration.security.deprecated','The older Security Scheme Object has no standard deprecation instruction','target-representation');
   }
   if(Object.hasOwn(value,'oauth2MetadataUrl'))issue(field('oauth2MetadataUrl'),'migration.security.metadata','The older Security Scheme Object cannot retain OAuth authorization-server metadata discovery','target-representation');
  }
  if(scope.kind==='oauth-flows'&&Object.hasOwn(value,'deviceAuthorization'))
   issue(field('deviceAuthorization'),'migration.security.device-authorization','The older OAuth Flows Object has no device authorization grant','target-representation');
  const named=scope.kind==='media'&&scope.family==='3.2'&&['3.0','3.1'].includes(target)&&
   (value.prefixEncoding!==undefined||value.itemEncoding!==undefined)&&
   [...mediaTypes.get(JSON.stringify([scope.resource,scope.pointer]))??[]].some(type=>type.split(';')[0].trim().toLowerCase()==='multipart/form-data')?
   new NamedMultipartEquivalence(graph).prove(scope,[...mediaTypes.get(JSON.stringify([scope.resource,scope.pointer]))??[]],target):undefined;
  if(scope.kind==='media'&&Object.hasOwn(value,'itemSchema')&&!named?.certificate){
   const types=[...mediaTypes.get(JSON.stringify([scope.resource,scope.pointer]))??[]];
   const kinds=types.map(type=>runtimeMediaKind(type)),item=graph.scopeAs(scope.resource,scope.pointer+'/itemSchema','schema');
   if(!item){issue(field('itemSchema'),'migration.media.item-owner','No captured item Schema Object is available','unavailable-proof');continue;}
   if(!types.length||types.every((type,index)=>!type.includes('*')&&['json','text'].includes(kinds[index]))){
    // An unbound definition, or a complete non-sequential representation,
    // must not gain an array assertion from an inapplicable itemSchema.
    // Its independently addressable schema retains the common neutral owner.
    if(source.doc.dataNode(pointer+'/itemSchema'))owners.move(item,source,pointer+'/itemSchema','inactive_media_item',{context:graph,layout:'array-item'});
   }else if(kinds.some((kind,index)=>!['json-lines','json-sequence','event-stream'].includes(kind)&&!types[index].split(';')[0].trim().toLowerCase().startsWith('multipart/'))){
    issue(field('itemSchema'),'migration.media.item-model','No captured sequential media model establishes an equivalent older whole-content array schema for this item constraint','unavailable-proof');continue;
   }else {
    const schema=graph.scopeAs(scope.resource,scope.pointer+'/schema','schema');
    if(schema&&source.doc.dataNode(pointer+'/schema')){
     const retained=owners.move(schema,source,pointer+'/schema','sequence_content_schema',{context:graph,layout:'array-item'});
     source.set(pointer+'/schema',{allOf:[{$ref:owners.reference(retained,target)},{type:'array'}]});
     source.move(pointer+'/itemSchema',pointer+'/schema/allOf/1/items');
    }else {source.set(pointer+'/schema',{type:'array'});source.move(pointer+'/itemSchema',pointer+'/schema/items');}
   }
  }
  if(scope.kind==='media'||scope.kind==='encoding'){
   // Empty positional rules perform exactly the documented default encoding.
   // Non-default positional or nested part instructions need a part-shape
   // conversion; archiving them would turn active wire behavior into metadata.
   const types=scope.kind==='media'?[...mediaTypes.get(JSON.stringify([scope.resource,scope.pointer]))??[]]:
       typeof value.contentType==='string'?value.contentType.split(',').map((type:string)=>type.trim()):[];
   if(scope.kind==='media'&&types.some(type=>type.includes('*'))&&(value.prefixEncoding!==undefined||value.itemEncoding!==undefined)){
    issue(scope,'migration.encoding.media-context','A media range does not establish one positional multipart interpretation','unavailable-proof');continue;
   }
   const inactiveMedia=scope.kind==='media'&&(!types.length||types.every(type=>!type.includes('*')&&
    !type.split(';')[0].trim().toLowerCase().startsWith('multipart/')&&type.split(';')[0].trim().toLowerCase()!=='application/x-www-form-urlencoded'));
   for(const name of ['prefixEncoding','itemEncoding',...(scope.kind==='encoding'||inactiveMedia?['encoding']:[])])if(Object.hasOwn(value,name)){
    if(named?.certificate&&(name==='prefixEncoding'||name==='itemEncoding'))continue;
    const rules=name==='prefixEncoding'?value[name]:name==='encoding'?Object.values(value[name]):[value[name]];
    const empty=rules.every((rule:unknown)=>rule!==null&&typeof rule==='object'&&Object.keys(rule).length===0);
    const inactive=inactiveMedia||types.length>0&&types.every(type=>!type.split(';')[0].trim().toLowerCase().startsWith('multipart/')&&!type.includes('*'));
    // Empty declarations select defaults. With a captured part model those
    // defaults still need the same source/target proof as explicit rules;
    // nested arrays in particular have different older defaults.
    const defaultModel=scope.kind==='media'&&(value.schema!==undefined||value.itemSchema!==undefined);
    const positional=scope.kind==='media'&&(name==='prefixEncoding'||name==='itemEncoding')&&(!empty||defaultModel)&&!inactive?
     new PositionalEncodingEquivalence(graph).prove(scope,name,types,target):undefined;
    if(empty&&!defaultModel||inactive||positional?.equivalent){
     if((inactive||positional?.equivalent)&&!empty){
      const prefix=scope.pointer+'/'+escape(name);
      const children=[...graph.entryScopes()].filter(child=>child.resource===scope.resource&&child.pointer.startsWith(prefix+'/'));
      for(const child of children){
       if(++work>200000)throw new SourceError('limit.migration.media-objects','Inactive encoding ownership exceeds 200000 captured descendants');
       if(child.kind!=='header')continue;
       const from=pointer+child.pointer.slice(scope.pointer.length);
       if(source.doc.dataNode(from))owners.move(child,source,from,'inactive_encoding_header',{context:graph,layout:'response-header'});
      }
      const schemas=children.filter(child=>child.kind==='schema'&&source.doc.dataNode(pointer+child.pointer.slice(scope.pointer.length)));
      for(const child of schemas)if(!schemas.some(parent=>parent!==child&&child.pointer.startsWith(parent.pointer+'/'))){
       const from=pointer+child.pointer.slice(scope.pointer.length);
       if(source.doc.dataNode(from))owners.move(child,source,from,'inactive_encoding_schema',{context:graph,layout:'array-item'});
      }
     }
     owners.retainNativeHistory(field(name),source,pointer+'/'+escape(name),'default_'+name,graph);
    }
    else issue(field(name),'migration.encoding.'+name,named?.reason??positional?.reason??'No captured part-shape certificate maps these positional or nested encoding instructions into the older named Encoding representation',named?.classification??positional?.classification??'unavailable-proof');
   }
  }
 }
}

/** 3.0 has referenceable Path Items but no components.pathItems map. An
 * unused standard Callback holder keeps each Path Item typed and addressable;
 * no callback is added to an Operation and no route is synthesized. */
export function relocatePathItemComponents(graphs:readonly ReferenceGraph[],sources:Map<string,SourcePlan>,
 families:readonly string[],target:string,owners:MigrationSchemaOwners):void {
 if(target!=='3.0')return;
 for(const scope of migrationScopes(graphs))if(scope.kind==='path-item'&&families.includes(scope.family)&&
  /^\/components\/pathItems\/[^/]+$/.test(scope.pointer)){
  const source=sources.get(scope.resource)!,pointer=source.current(scope.pointer);if(pointer===undefined||!source.doc.dataNode(pointer))continue;
  const destination=owners.allocate(source,'/components/callbacks','path_item',JSON.stringify([scope.resource,scope.pointer]));
  owners.admit(source,4);source.set(destination.pointer,{});source.move(pointer,destination.pointer+'/{$url}');
  source.presentationChanges.push(destination.pointer);
 }
 for(const [resource,source]of sources)if(graphs.some(graph=>families.includes(graph.specifications.get(resource)?.family??''))&&
  source.doc.dataNode('/components/pathItems')?.children.size===0)source.remove('/components/pathItems');
}
