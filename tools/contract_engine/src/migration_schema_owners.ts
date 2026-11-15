import {createHash} from 'node:crypto';
import {componentLocation,richTextField} from './authoring';
import {escape,segments,SourceError,type Range,type SourceDocument} from './document';
import {documentUriFields,documentUriOccurrences,type DocumentUriOccurrence} from './document_uris';
import {documentUriBase,resolveUri,pointerFragment,schemaResourceContextIdentity,type ReferenceGraph,type GraphScope,type GraphReference} from './reference_graph';
import type {SourceLocation,SourcePlan} from './source_plan';
import {logicalSourcePointers} from './source_yaml_ownership';
import {modernFamily} from './specification';
import {projectSchemaReference} from './schema_reference_projection';
import {capturedMigrationSyntax,migrationMappingSyntax,type MigrationPlannedHistory} from './migration_emission';
import {capturedSchemaResources} from './migration_schema_resource_contexts';

const inside=(pointer:string,root:string)=>pointer===root||pointer.startsWith(root+'/');

export type MigrationCapturedFieldEffect=Readonly<{kind:'omit'}|{kind:'value';value:unknown}|{kind:'rename';name:string}>;
type SemanticOwner={readonly source:GraphScope;readonly owner:GraphScope;readonly location:SourceLocation;fields?:ReadonlyMap<string,MigrationCapturedFieldEffect>;context?:Readonly<{base?:string;frame?:Readonly<{location:SourceLocation;scope:GraphScope}>}>};
export type MigrationOwnerLayout='array-item'|'response-header';
export type MigrationApplicationKind='condition'|'dependency'|'allOf'|'anyOf'|'oneOf';
export type MigrationOperationSlot=Readonly<{
    parameters?:readonly SourceLocation[];
    servers?:Readonly<{source?:SourcePlan;pointer?:string;urls:readonly string[]}>;
}>;

/** Generated schema and OpenAPI object owners share one reservation/provenance boundary. A label
 * describes the reviewed restructuring; identity comes from the captured use,
 * never from payload keys or whichever entry happened to be visited first. */
export class MigrationSchemaOwners {
    private readonly reserved=new Set<string>();
    private readonly externalIdentities:ReadonlySet<string>;
    private edits=0;
    private work=0;
    private readonly resourceIdentities=new Set<string>();
    private readonly entryUses=new Map<string,SemanticOwner[]>();
    private readonly additionalUses=new Map<string,{location:SourceLocation;excludedFields:ReadonlySet<string>}[]>();
    private readonly copiedOperationIds=new Set<string>();
    private readonly connectionAliases=new Map<string,string>();
    private readonly documentUris=new WeakMap<ReferenceGraph,readonly DocumentUriOccurrence[]>();
    private identityConsumers?:readonly SourceLocation[];
    private useWork=0;
    constructor(private graph:ReferenceGraph,
        private readonly sources:ReadonlyMap<string,SourcePlan>,
        private readonly generatedResource:(format?:SourceDocument['format'],schemaOnly?:boolean)=>SourcePlan,reservedIdentities:Iterable<string>=[],
        private contexts:readonly ReferenceGraph[]=[graph],
        private readonly connectionNames:ReadonlySet<string>,
        readonly authoredDialect:(scope:GraphScope)=>string|undefined){
        this.contexts=[...contexts].sort((a,b)=>a.root.localeCompare(b.root));
        this.externalIdentities=new Set([...reservedIdentities].map(uri=>new URL(uri).href));
    }

    /** Qualified field effects belong to the captured semantic occurrence.
     * All its final copies consume the same immutable effect map; a later
     * family never reconstructs a retired field from copied source text. */
    recordFieldEffect(context:ReferenceGraph,scope:GraphScope,relative:string,effect:MigrationCapturedFieldEffect):void {
        const id=this.useKey(context.root,scope,scope.kind);
        const uses=this.entryUses.get(id)??[];
        const same=uses.filter(use=>schemaResourceContextIdentity(use.source)===schemaResourceContextIdentity(scope)&&use.source.schemaParent===scope.schemaParent);
        if(!same.length)same.push(this.remember(id,scope,{resource:scope.resource,pointer:scope.pointer},scope));
        const fields=new Map(same.find(use=>use.fields)?.fields??[]),previous=fields.get(relative);
        if(previous&&JSON.stringify(previous)!==JSON.stringify(effect))throw new SourceError('migration.emission','Captured field effects require conflicting final meanings');
        fields.set(relative,effect);for(const use of same)use.fields=fields;
    }
    fieldEffects(context:ReferenceGraph,scope:GraphScope):ReadonlyMap<string,MigrationCapturedFieldEffect> {
        return this.entryUses.get(this.useKey(context.root,scope,scope.kind))?.find(use=>
            schemaResourceContextIdentity(use.source)===schemaResourceContextIdentity(scope)&&use.source.schemaParent===scope.schemaParent&&use.fields)?.fields??new Map();
    }
    /** Reserve final output membership without inserting an empty CST slot. */
    reserveOutputOccurrence(context:ReferenceGraph,scope:GraphScope,label:string,layout:MigrationOwnerLayout,identity:string,targetFamily:string=context.family):SourceLocation {
        const schema=layout==='array-item',source=schema?this.generatedResource(context.docs.get(scope.resource)!.format,true):this.sources.get(context.root)!;
        const container=schema?'/allOf':componentLocation('responses',targetFamily)!;
        const root=this.reserveLocation(source,container,label,identity);
        return schema?root:{...root,pointer:root.pointer+'/headers/Header'};
    }

    /** Structural edits acquire a new immutable interpretation, while final
     * reservations and occurrence associations retain their one owner. */
    useCapture(graph:ReferenceGraph,contexts:readonly ReferenceGraph[]):void {
        if(this.graph===graph)return;
        this.graph=graph;this.contexts=[...contexts].sort((a,b)=>a.root.localeCompare(b.root));
        this.identityConsumers=undefined;
        for(const [id,uses]of this.entryUses){
            this.inspectUse();
            const [namespace,resource,pointer,kind]=JSON.parse(id) as string[];
            const captured=uses.filter(use=>use.source.resource===resource&&use.source.pointer===pointer);
            if(captured.length===uses.length)continue;
            const context=this.contexts.find(graph=>graph.root===namespace),scope=context?.scopeAs(resource,pointer,kind);
            const retained=uses.filter(use=>captured.includes(use)||!captured.some(origin=>origin.location===use.location)&&
                (use.location.resource===resource&&use.location.pointer===pointer||scope&&context!.isEntryUse(scope)));
            if(retained.length)this.entryUses.set(id,retained);else this.entryUses.delete(id);
        }
    }

    private inspectUse():void {
        if(++this.useWork>2000000)throw new SourceError('limit.migration.owners','Semantic owner lookup exceeds 2000000 captured use states');
    }
    private useKey(namespace:string,origin:SourceLocation,kind:string):string {
        return JSON.stringify([namespace,origin.resource,origin.pointer,kind]);
    }
    private remember(id:string,origin:GraphScope,destination:SourceLocation,owner:GraphScope):SemanticOwner {
        this.inspectUse();const uses=this.entryUses.get(id)??[];
        const index=uses.findIndex(use=>{
            this.inspectUse();return use.location===destination&&use.source.resource===origin.resource&&use.source.pointer===origin.pointer&&
                use.owner.resource===owner.resource&&use.owner.pointer===owner.pointer&&use.owner.kind===owner.kind&&
                schemaResourceContextIdentity(use.owner)===schemaResourceContextIdentity(owner)&&
                schemaResourceContextIdentity(use.source)===schemaResourceContextIdentity(origin)&&use.source.schemaParent===origin.schemaParent;
        });
        if(index<0){
            const fields=uses.find(use=>schemaResourceContextIdentity(use.source)===schemaResourceContextIdentity(origin)&&use.source.schemaParent===origin.schemaParent)?.fields;
            uses.push({source:origin,owner,location:destination,...(fields?{fields}:{})});
        }
        this.entryUses.set(id,uses);
        return uses[index<0?uses.length-1:index];
    }
    rememberEntry(namespace:string,origin:GraphScope,destination:SourceLocation,owner:GraphScope=origin,mode:'refine'|'capture'='refine'):void {
        const id=this.useKey(namespace,origin,origin.kind);
        const uses=this.entryUses.get(id)??[],previousUses=uses.filter(previous=>{
            this.inspectUse();return schemaResourceContextIdentity(previous.source)===schemaResourceContextIdentity(origin)&&
                previous.source.schemaParent===origin.schemaParent;
        });
        // Re-admitting a previously captured role keeps its final selection.
        if(mode==='capture'&&previousUses.length)return;
        const target=this.entryOwner(namespace,destination,origin.kind);
        const affected=previousUses.length?previousUses:uses.filter(use=>use.location.resource===origin.resource&&use.location.pointer===origin.pointer);
        const endpoints=new Set(affected.map(use=>use.location));
        if(!endpoints.size){
            const existing=this.entryUses.get(this.useKey(namespace,target,origin.kind))?.find(use=>
                use.location.resource===target.resource&&use.location.pointer===target.pointer&&
                schemaResourceContextIdentity(use.owner)===schemaResourceContextIdentity(owner));
            endpoints.add(existing?.location??{...target});
        }
        // Captured origins and current material coordinates share a direct
        // endpoint. Relocation changes that coordinate once; no intermediate
        // owner edge is retained or followed by later lookups.
        for(const endpoint of endpoints){
            this.inspectUse();const previous=this.useKey(namespace,endpoint,origin.kind),next=this.useKey(namespace,target,origin.kind);
            if(previous!==next){
                const copies=this.additionalUses.get(previous);
                if(copies){this.additionalUses.delete(previous);this.additionalUses.set(next,[...this.additionalUses.get(next)??[],...copies]);}
            }
            endpoint.resource=target.resource;endpoint.pointer=target.pointer;
            const captured=this.remember(id,origin,endpoint,owner),material=this.entryUses.get(next)??[];
            if(!material.includes(captured))material.push(captured);
            this.entryUses.set(next,material);
        }
        if(origin.kind==='operation'&&(origin.resource!==destination.resource||origin.pointer!==destination.pointer)){
            const name=this.sources.get(origin.resource)?.doc.dataNode(origin.pointer)?.value?.operationId;
            if(typeof name==='string')this.copiedOperationIds.add(name);
        }
    }
    retainBinding(namespace:string,scope:GraphScope):void {
        const owner=this.entryOwner(namespace,scope,scope.kind);
        if(owner.resource!==scope.resource||owner.pointer!==scope.pointer)
            throw new SourceError('migration.owners.binding','A public binding cannot replace an independently owned material occurrence');
        this.rememberEntry(namespace,scope,scope);
        this.rememberContext(namespace,scope,scope,false);
    }
    operationNameHasVariants(name:string):boolean{return this.copiedOperationIds.has(name);}
    rememberContext(namespace:string,scope:GraphScope,destination:SourceLocation,preserveBase:boolean,expectedBase?:string):void {
        const id=this.useKey(namespace,scope,scope.kind),uses=this.entryUses.get(id);
        if(!uses)throw new SourceError('migration.owners.context','A captured context requires an owned occurrence');
        const index=uses.findIndex(use=>use.location.resource===destination.resource&&use.location.pointer===destination.pointer&&
            use.source.resource===scope.resource&&use.source.pointer===scope.pointer&&
            schemaResourceContextIdentity(use.source)===schemaResourceContextIdentity(scope));
        if(index<0)throw new SourceError('migration.owners.context','A captured context has no matching material occurrence');
        uses[index].context=preserveBase?{base:expectedBase??scope.base}:{};
    }
    planningContexts(current:ReadonlyMap<string,readonly SourceLocation[]>):readonly Readonly<{namespace:string;scope:GraphScope;location:SourceLocation;base?:string;metadataOnly?:true}>[] {
        const result:{namespace:string;scope:GraphScope;location:SourceLocation;base?:string;metadataOnly?:true}[]=[],namespaces=new Set(this.contexts.map(graph=>graph.root));
        for(const [id,uses]of this.entryUses){
            const [namespace,resource,pointer]=JSON.parse(id) as string[];if(!namespaces.has(namespace))continue;
            for(const use of uses){
                this.inspectUse();if(!use.context||use.source.resource!==resource||use.source.pointer!==pointer)continue;
                const terminal=this.entryOwner(namespace,use.source,use.source.kind);
                if(terminal.resource!==use.location.resource||terminal.pointer!==use.location.pointer)continue;
                for(const location of this.entryLocations(namespace,use.source,use.source,current)){
                    if(this.retainedValue(location))continue;
                    const frame=use.context.frame;
                    if(frame)for(const at of current.get(JSON.stringify([frame.location.resource,frame.location.pointer]))??[])
                        result.push({namespace,scope:frame.scope,location:at,base:use.context.base??frame.scope.base,metadataOnly:true});
                    // Intrinsic subschemas inherit this same captured owner.
                    // Re-admitting each child as a standalone root would turn
                    // permitted legacy boolean fields into invalid schemas.
                    if(use.source.kind==='schema'&&use.source.schemaParent!==undefined){
                        const origin={resource:use.source.resource,pointer:use.source.schemaParent};
                        if(this.entryUses.has(this.useKey(namespace,origin,'schema'))){
                            const parent=this.entryOwner(namespace,origin,'schema');
                            if((current.get(JSON.stringify([parent.resource,parent.pointer]))??[]).some(at=>
                                at.resource===location.resource&&location.pointer.startsWith(at.pointer+'/')))continue;
                        }
                    }
                    result.push({namespace,scope:use.source,location,...use.context});
                }
            }
        }
        return result;
    }
    rememberFrame(namespace:string,scope:GraphScope,destination:SourceLocation,frame:SourceLocation):void {
        const uses=this.entryUses.get(this.useKey(namespace,scope,scope.kind))!,index=uses.findIndex(use=>
            use.location.resource===destination.resource&&use.location.pointer===destination.pointer&&
            use.source.resource===scope.resource&&use.source.pointer===scope.pointer);
        if(index<0||!uses[index].context)throw new SourceError('migration.owners.context','A resource frame requires its captured final occurrence');
        uses[index].context={...uses[index].context,frame:{location:frame,scope}};
    }
    entryOwner(namespace:string,origin:SourceLocation,kind:string):SourceLocation {
        this.inspectUse();const terminal=new Map<string,SourceLocation>();
        for(const use of this.entryUses.get(this.useKey(namespace,origin,kind))??[])
            terminal.set(JSON.stringify([use.location.resource,use.location.pointer]),use.location);
        if(!terminal.size)return {resource:origin.resource,pointer:origin.pointer};
        if(terminal.size===1)return {...terminal.values().next().value!};
        const range:Range=this.sources.get(origin.resource)?.doc.dataNode(origin.pointer)?.range??[0,0];
        throw new SourceError('migration.owners.ambiguous-use','This connection needs a specific material occurrence among independent typed owners',range,'unsupported',{...origin,range});
    }
    /** Project a typed occurrence or one of its fields, then apply the same
     * CST provenance used by conversion. Payload copies from another entry
     * cannot become this occurrence's connection fields or dynamic candidates. */
    entryLocations(namespace:string,location:SourceLocation,scope:GraphScope|undefined,
        current:ReadonlyMap<string,readonly SourceLocation[]>):readonly SourceLocation[] {
        this.inspectUse();
        // A representation change can place a captured field outside its old
        // native object, such as an external locator becoming inline bytes.
        // Its explicit final endpoint takes precedence over owner suffixes.
        if(scope&&location.pointer!==scope.pointer&&this.entryUses.has(this.useKey(namespace,location,scope.kind)))
            scope={...scope,...location};
        const uses:SourceLocation[]=[],suffix=scope?location.pointer.slice(scope.pointer.length):'';
        if(scope){
            if(location.resource!==scope.resource||location.pointer!==scope.pointer&&!location.pointer.startsWith(scope.pointer+'/'))
                throw new SourceError('migration.owners.field-context','A connection field is outside its captured semantic owner');
            const pending:SourceLocation[]=[scope],seen=new Set<string>();
            // Multiple independently named consumers can need the same native
            // definition. They are additional material occurrences, rather
            // than competing refinements of its canonical owner. Fields keep
            // their captured suffix and ordinary CST conversion coordinates.
            for(let index=0;index<pending.length;index++){
                this.inspectUse();const owner=this.entryOwner(namespace,pending[index],scope.kind),id=this.useKey(namespace,owner,scope.kind);
                if(seen.has(id))continue;seen.add(id);
                uses.push(owner);
                for(const copy of this.additionalUses.get(id)??[]){
                    this.inspectUse();
                    if(suffix&&copy.excludedFields.has(segments(suffix)[0]))continue;
                    pending.push(copy.location);
                }
            }
        }else uses.push(location);
        return uses.flatMap(owner=>{
            const material=current.get(JSON.stringify([owner.resource,owner.pointer]))??[];
            if(!suffix)return material;
            // A later structural mapping can move/rename a field within its
            // final owner. The captured field's CST relation owns that new
            // coordinate; the owner's original suffix is no longer its path.
            const fields=(current.get(JSON.stringify([location.resource,location.pointer]))??[]).filter(field=>material.some(at=>
                field.resource===at.resource&&(field.pointer===at.pointer||field.pointer.startsWith(at.pointer+'/'))));
            return fields.length?fields:current.get(JSON.stringify([owner.resource,owner.pointer+suffix]))??[];
        });
    }
    rememberAdditionalUse(namespace:string,origin:GraphScope,destination:SourceLocation,excludedFields:ReadonlySet<string>=new Set()):void {
        this.inspectUse();const owner=this.entryOwner(namespace,origin,origin.kind),id=this.useKey(namespace,owner,origin.kind);
        const uses=this.additionalUses.get(id)??[];
        if(!uses.some(use=>use.location.resource===destination.resource&&use.location.pointer===destination.pointer&&
            JSON.stringify([...use.excludedFields].sort())===JSON.stringify([...excludedFields].sort())))uses.push({location:destination,excludedFields});
        this.additionalUses.set(id,uses);
    }
    rememberFieldUse(namespace:string,scope:GraphScope,field:SourceLocation,destination:SourceLocation):void {
        const source={...scope,...field},id=this.useKey(namespace,field,scope.kind);
        if(this.entryUses.get(id)?.some(use=>use.location.resource===destination.resource&&use.location.pointer===destination.pointer))return;
        if(this.entryUses.has(id))this.rememberAdditionalUse(namespace,source,destination);
        else this.remember(id,source,{...destination},scope);
        this.rememberMaterialCoordinates(this.sources.get(destination.resource)!,destination.pointer);
    }
    private roleKey(scope:GraphScope):string {
        return this.useKey('native-role:'+JSON.stringify([schemaResourceContextIdentity(scope),scope.schemaParent]),scope,scope.kind);
    }
    rememberRole(namespace:string,scope:GraphScope,destination:SourceLocation):void {
        const use=this.entryUses.get(this.useKey(namespace,scope,scope.kind))?.find(use=>
            use.location.resource===destination.resource&&use.location.pointer===destination.pointer&&
            use.source.resource===scope.resource&&use.source.pointer===scope.pointer);
        if(use&&!this.entryUses.has(this.roleKey(scope)))this.entryUses.set(this.roleKey(scope),[use]);
    }
    roleOwners(scope:GraphScope):readonly Readonly<SemanticOwner>[] {
        this.inspectUse();return this.entryUses.get(this.roleKey(scope))??[];
    }


    contextOf(scope:GraphScope):ReferenceGraph|undefined {
        return this.contexts.find(context=>{
            this.inspectUse();const captured=context.scopeAs(scope.resource,scope.pointer,scope.kind);
            return captured!==undefined&&context.isEntryUse(captured)&&captured.schemaParent===scope.schemaParent&&
                captured.sourceKind===scope.sourceKind&&schemaResourceContextIdentity(captured)===schemaResourceContextIdentity(scope);
        });
    }

    /** A reference to the exact root can enter it without its lexical parent,
     * including recursive entries from child instances. Descendant consumers
     * do not, by themselves, invalidate a parent's same-instance assumptions. */
    hasRootConsumer(origin:SourceLocation,references:readonly GraphReference[]):boolean {
        const value=this.graph.docs.get(origin.resource)?.dataNode(origin.pointer)?.value;
        if(['$id','$anchor','$dynamicAnchor'].some(name=>typeof value?.[name]==='string'))return true;
        const matches=(at:SourceLocation)=>at.resource===origin.resource&&at.pointer===origin.pointer;
        return references.some(reference=>{
            this.inspectUse();if(reference.kind!=='schema')return false;
            return reference.resolution==='resolved'&&matches({resource:reference.targetResource!,pointer:reference.targetPointer!})||
                reference.dynamic?.candidates.some(matches)===true||reference.candidateTargets?.some(matches)===true;
        });
    }

    /** Inactive assertions can retire only when no other captured use needs
     * their material schemas or connection proofs. Callers supply all entry
     * captures; the first graph's namespace cannot choose their targets. */
    hasConsumers(at:SourceLocation,references:readonly GraphReference[]):boolean {
        const within=(target:SourceLocation)=>target.resource===at.resource&&
            (target.pointer===at.pointer||target.pointer.startsWith(at.pointer+'/'));
        // A declared resource/anchor remains an independent address even when
        // the captured project contains no incoming reference to it. Inactive
        // assertion pruning must not erase that published schema identity.
        if(this.identityConsumers===undefined){
            const identities=new Map<string,SourceLocation>();
            for(const context of this.contexts)for(const scope of context.entryScopes()){
                this.inspectUse();if(scope.kind!=='schema')continue;
                const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
                if(['$id','$anchor','$dynamicAnchor'].some(name=>typeof value?.[name]==='string'))
                    identities.set(JSON.stringify([scope.resource,scope.pointer]),scope);
            }
            this.identityConsumers=[...identities.values()];
        }
        if(this.identityConsumers.some(identity=>{this.inspectUse();return within(identity);}))return true;
        return references.some(reference=>{
            this.inspectUse();
            if(within(reference))return reference.connection!==undefined||reference.keyword==='$dynamicRef';
            if(reference.kind!=='schema')return false;
            return reference.resolution==='resolved'&&within({resource:reference.targetResource!,pointer:reference.targetPointer!})||
                reference.dynamic?.candidates.some(target=>{this.inspectUse();return within(target);})===true||
                reference.candidateTargets?.some(target=>{this.inspectUse();return within(target);})===true;
        });
    }

    /** A specialized resource has its own identity; copying the old $id would
     * make independent target owners ambiguous. This identity is embedded in
     * its owning document and never grants permission to acquire another file. */
    resourceIdentity(entry:string,identity:string):string {
        if(this.resourceIdentities.size>=2048)throw new SourceError('limit.migration.owners','Resource specialization exceeds 2048 identities');
        const stem=createHash('sha256').update(JSON.stringify([entry,identity])).digest('hex');
        let index=0;
        for(;;){
            const value='urn:busyapi-schema-owner:'+stem+(index?'_'+index:'');
            if(!this.contexts.some(context=>context.identities.has(value))&&!this.externalIdentities.has(value)&&!this.resourceIdentities.has(value)){
                this.resourceIdentities.add(value);return value;
            }
            if(++index>2048)throw new SourceError('limit.migration.owners','No bounded collision-free resource identity is available');
        }
    }

    admit(source:SourcePlan,edits=1,outputLength=source.doc.text.length):void {
        this.edits+=edits;this.work+=(source.doc.text.length+outputLength)*edits;
        if(this.edits>4096||this.work>128*1024*1024)
            throw new SourceError('limit.migration.owners','Schema specialization exceeds its bounded CST edit work');
    }

    /** Retired native fields are exact literal values under an allocator-owned
     * Schema annotation. Later converters must not reinterpret their old CST
     * provenance as a surviving native role. Reuse the common reservations. */
    retainedValue(location:SourceLocation):boolean {
        const parts=segments(location.pointer);
        for(let index=0;index<parts.length;index++)if(parts[index]==='x-busyapi-retained-value'){
            const owner='/'+parts.slice(0,index).map(escape).join('/');
            if(this.reserved.has(JSON.stringify([location.resource,owner])))return true;
        }
        return false;
    }

    reserve(origin:SourceLocation,label:string,identity=JSON.stringify([origin.resource,origin.pointer]),destination?:SourceLocation,schemaOnly='kind' in origin&&origin.kind==='schema'):{source:SourcePlan;location:SourceLocation} {
        if(destination){
            const source=this.sources.get(destination.resource)!;
            return {source,location:this.allocate(source,destination.pointer,label,identity)};
        }
        const entry=this.generatedResource(this.sources.get(origin.resource)?.doc.format,schemaOnly);
        const container=schemaOnly?'/allOf':'';
        return {source:entry,location:this.allocate(entry,container,label,identity)};
    }
    reserveSchema(origin:SourceLocation,label:string):{source:SourcePlan;location:SourceLocation}{
        return this.reserve(origin,label,undefined,undefined,true);
    }
    markProjectionSource(scope:GraphScope):void {
        this.rememberEntry('guard-source',scope,{resource:scope.resource,pointer:scope.pointer},scope,'capture');
    }
    isProjectionSource(scope:GraphScope):boolean{return this.entryUses.has(this.useKey('guard-source',scope,scope.kind));}
    retireApplication(scope:GraphScope,kind:MigrationApplicationKind):void {
        this.rememberEntry('schema-application-retired:'+kind,scope,{resource:scope.resource,pointer:scope.pointer});
    }
    applicationRetired(scope:GraphScope,kind:MigrationApplicationKind):boolean {
        return this.entryUses.has(this.useKey('schema-application-retired:'+kind,scope,scope.kind));
    }

    materialLocations(origin:SourceLocation):readonly {source:SourcePlan;location:SourceLocation}[] {
        const found:{source:SourcePlan;location:SourceLocation}[]=[];
        for(const [resource,source]of this.sources){
            const pointers=resource===origin.resource?source.origins.get(origin.pointer):source.foreignOrigins.get(origin.resource+'#'+origin.pointer);
            for(const pointer of pointers??[]){this.inspectUse();found.push({source,location:{resource,pointer}});}
        }
        return found;
    }
    uniqueLocation(origin:SourceLocation):{source:SourcePlan;location:SourceLocation} {
        const found=this.materialLocations(origin);
        // A prepared canonical scope can retain an explicit forwarding use
        // alongside historical copy provenance. Its exact captured coordinate
        // selects that interpretation; relocated scopes need a unique survivor.
        const captured=found.filter(value=>value.location.resource===origin.resource&&value.location.pointer===origin.pointer);
        if(captured.length===1)return captured[0];
        if(found.length!==1){
            const range=this.sources.get(origin.resource)?.doc.dataNode(origin.pointer)?.range??[0,0];
            throw new SourceError('migration.owners.source-coordinate','A projected schema or field requires one surviving captured material coordinate',range,'unsupported',{...origin,range});
        }
        return found[0];
    }
    capturedSchema(location:SourceLocation):GraphScope|undefined {
        let selected:GraphScope|undefined;
        const source=this.sources.get(location.resource);if(!source)return;
        for(const context of this.contexts)for(const scope of context.entryScopes())if(scope.kind==='schema'){
            this.inspectUse();const pointers=scope.resource===source.original.id?source.origins.get(scope.pointer):source.foreignOrigins.get(scope.resource+'#'+scope.pointer);
            if(!pointers?.has(location.pointer))continue;
            if(selected&&(selected.family!==scope.family||schemaResourceContextIdentity(selected)!==schemaResourceContextIdentity(scope)))return;
            selected=scope;
        }
        return selected;
    }

    /** All schema and object variants use this reservation boundary, including
     * finite request/response and discriminator states. The caller supplies
     * the captured semantic state; payload member names never choose identity. */
    allocate(source:SourcePlan,container:string,label:string,identity:string,excludedNames:ReadonlySet<string>=new Set()):SourceLocation {
        const location=this.reserveLocation(source,container,label,identity,excludedNames);
        if(source.doc.dataNode(container)?.kind==='array'){
            this.admit(source);source.set(location.pointer,{});
            source.origins.set(location.pointer,new Set([location.pointer]));
        }
        return location;
    }
    private reserveLocation(source:SourcePlan,container:string,label:string,identity:string,excludedNames:ReadonlySet<string>=new Set()):SourceLocation {
        if(source.doc.dataNode(container)?.kind==='array'){
            if(this.reserved.size>=2048)throw new SourceError('limit.migration.owners','Schema specialization exceeds 2048 generated owners');
            let index=source.doc.dataNode(container)!.children.size;
            while(this.reserved.has(JSON.stringify([source.doc.id,container+'/'+index])))index++;
            if(index>=4096)throw new SourceError('limit.migration.owners','Anonymous schema reservations exceed 4096 slots');
            const location={resource:source.doc.id,pointer:container+'/'+index};
            this.reserved.add(JSON.stringify([location.resource,location.pointer]));
            return location;
        }
        const stem='_migrated_'+label+'_'+createHash('sha256')
            .update(identity).digest('hex').slice(0,24);
        let pointer=container+'/'+stem,index=0;
        const key=(pointer:string)=>JSON.stringify([source.doc.id,pointer]);
        while(source.doc.dataNode(pointer)||this.reserved.has(key(pointer))||excludedNames.has(segments(pointer).at(-1)!)){
            if(++index>65536)throw new SourceError('limit.migration.owners','No bounded collision-free material owner name is available');
            pointer=container+'/'+stem+'_'+index;
        }
        if(this.reserved.size>=2048)throw new SourceError('limit.migration.owners','Schema specialization exceeds 2048 generated owners');
        this.reserved.add(key(pointer));
        return {resource:source.doc.id,pointer};
    }
    /** Only an allocator-owned fresh Schema slot may replace its empty
     * reservation. Ordinary copy collisions retain their existing rejection. */
    copyInto(input:SourcePlan,from:string,location:SourceLocation,entryComments=false):void {
        const output=this.sources.get(location.resource)!,reserved=this.reserved.has(JSON.stringify([location.resource,location.pointer]))&&
            !output.original.dataNode(location.pointer)&&output.doc.dataNode(location.pointer)?.kind==='object'&&
            output.doc.dataNode(location.pointer)!.children.size===0;
        output.copy(input,from,location.pointer,entryComments,reserved);
        // A coherent capture can immediately analyse any child of this new
        // final slot. Register those concrete coordinates once alongside the
        // foreign source provenance, without rescanning the whole document.
        this.rememberMaterialCoordinates(output,location.pointer);
    }
    private rememberMaterialCoordinates(output:SourcePlan,pointer:string):void {
        const pending=[pointer];
        while(pending.length){
            this.inspectUse();const at=pending.pop()!;
            if(!output.origins.has(at))output.origins.set(at,new Set([at]));
            for(const name of output.doc.dataNode(at)?.children.keys()??[])pending.push(at+'/'+escape(name));
        }
    }
    /** Newly generated references use the coordinated target component name.
     * Captured references retain the existing provenance-based repair path. */
    reference(location:SourceLocation,targetFamily:string):string {
        const prefix='/components/schemas/';
        const native=this.graph.specifications.get(location.resource);
        const pointer=targetFamily==='2.0'&&native&&location.pointer.startsWith(prefix)?
            '/definitions/'+location.pointer.slice(prefix.length):targetFamily!=='2.0'&&native?.family==='2.0'&&location.pointer.startsWith('/definitions/')?
                prefix+location.pointer.slice('/definitions/'.length):location.pointer;
        return location.resource+pointerFragment(pointer);
    }

    /** Own an in-place applicator separately from its containing assertions.
     * Guard composition replaces this use, while ordinary/independent entries
     * keep the original effect. Both the holder and use live in the existing
     * semantic-owner index; field provenance follows subsequent CST moves. */
    isolateApplication(scope:GraphScope,source:SourcePlan,pointer:string,kind:MigrationApplicationKind,
        fields:readonly string[],target:string):{source:SourcePlan;location:SourceLocation} {
        const namespace='schema-application:'+kind;
        if(this.entryUses.has(this.useKey(namespace,scope,scope.kind))){
            const location=this.entryOwner(namespace,scope,scope.kind);
            return {source:this.sources.get(location.resource)!,location};
        }
        const effect=this.reserveSchema(scope,kind+'_application');this.admit(effect.source);effect.source.set(effect.location.pointer,{});
        for(const field of fields){
            const at=pointer+'/'+escape(field);if(!source.doc.dataNode(at))continue;
            this.admit(source,4);this.admit(effect.source,4);
            const destination=effect.location.pointer+'/'+escape(field);
            if(source===effect.source)source.move(at,destination,true);
            else {effect.source.copy(source,at,destination,true);source.remove(at,true,false);}
        }
        this.admit(source,2);const collection=pointer+'/allOf';
        if(!source.doc.dataNode(collection))source.set(collection,[]);
        const use=collection+'/'+source.doc.dataNode(collection).children.size+'/$ref';
        source.set(use.slice(0,-5),{$ref:this.reference(effect.location,target)});
        // The origin is inside a newly reserved holder, so it cannot shadow
        // an authored field whose former array index was reused by this use.
        const origin={...effect.location,pointer:effect.location.pointer+'/use/$ref'};
        if(origin.resource===source.original.id)source.origins.set(origin.pointer,new Set([use]));
        else source.foreignOrigins.set(origin.resource+'#'+origin.pointer,new Set([use]));
        this.rememberEntry(namespace,scope,effect.location);
        this.rememberEntry(namespace+':use',scope,origin);
        return effect;
    }
    applicationUse(scope:GraphScope,kind:MigrationApplicationKind):SourceLocation|undefined {
        const namespace='schema-application:'+kind+':use';
        if(!this.entryUses.has(this.useKey(namespace,scope,scope.kind)))return;
        return this.entryOwner(namespace,scope,scope.kind);
    }

    /** Resolve a converted schema use against captured fixed bindings first.
     * Generated references have no authored locator; their absolute physical
     * addresses use the allocator's target component spelling. No URI search
     * through literal values or new dynamic-binding assumption is involved. */
    materialReference(source:SourcePlan,pointer:string,targetFamily:string):SourceLocation|undefined {
        const destinations=new Map<string,SourceLocation>();
        for(const context of this.contexts)for(const reference of context.entryReferences()){
            this.inspectUse();if(reference.kind!=='schema'||reference.connection||!['$ref','$dynamicRef'].includes(reference.keyword))continue;
            const field=reference.pointer+'/'+escape(reference.keyword);
            const locations=source.original.id===reference.resource?source.origins.get(field):source.foreignOrigins.get(reference.resource+'#'+field);
            if(!locations?.has(pointer+'/$ref')&&!locations?.has(pointer+'/$dynamicRef'))continue;
            const projected=projectSchemaReference(reference);if(projected.state!=='fixed')return;
            const material=this.uniqueLocation(projected.target).location;
            destinations.set(JSON.stringify([material.resource,material.pointer]),material);
        }
        if(destinations.size)return destinations.size===1?[...destinations.values()][0]:undefined;
        const value=source.doc.dataNode(pointer)?.value,ref=value?.$ref;
        if(typeof ref!=='string')return;
        const url=new URL(ref,source.doc.id),fragment=decodeURIComponent(url.hash.slice(1));url.hash='';
        if(fragment&&!fragment.startsWith('/'))return;
        const material=this.sources.get(url.href);if(!material)return;
        if(material.doc.dataNode(fragment))return {resource:url.href,pointer:fragment};
        const prefix=targetFamily==='2.0'?'/definitions/':'/components/schemas/';
        if(!fragment.startsWith(prefix))return;
        const pointerAt=(targetFamily==='2.0'?'/components/schemas/':'/definitions/')+fragment.slice(prefix.length);
        return material.doc.dataNode(pointerAt)?{resource:url.href,pointer:pointerAt}:undefined;
    }

    /** A flat declaration copies value fields, not the independent Schema
     * Object's target identity. Preserve exact CST data/comments and retire
     * schema-target provenance only in the new use. */
    copyAssertionField(source:SourcePlan,pointer:string,input:SourcePlan,from:string):void {
        const captured=input.fork();this.admit(source,4);
        if(source.doc.dataNode(pointer))source.remove(pointer,true,true,true);
        source.copy(captured,from,pointer,true);
        for(const context of this.contexts)for(const scope of context.entryScopes())if(scope.kind==='schema'){
            this.inspectUse();const locations=scope.resource===source.original.id?source.origins.get(scope.pointer):source.foreignOrigins.get(scope.resource+'#'+scope.pointer);
            for(const at of [...locations??[]])if(at===pointer||at.startsWith(pointer+'/'))locations!.delete(at);
        }
    }

    materializeNativeUse(scope:GraphScope,source:SourcePlan,pointer:string,input:SourcePlan,from:string):void {
        const captured=input.fork();
        // Ignored siblings remain literal data. A pure Reference Object needs
        // no historical holder once its actual native use is materialized.
        if(Object.keys(source.doc.dataNode(pointer)!.value).some(name=>name!=='$ref'))
            this.retainLiteralValue(scope,source,pointer,'native_reference',true);
        else source.remove(pointer);
        for(const current of this.sources.values()){
            const roots=current.original.id===scope.resource?current.origins.get(scope.pointer):current.foreignOrigins.get(scope.resource+'#'+scope.pointer);
            roots?.clear();
            const locations=current.original.id===scope.resource?current.origins.get(scope.pointer+'/$ref'):
                current.foreignOrigins.get(scope.resource+'#'+scope.pointer+'/$ref');
            locations?.clear();
        }
        this.admit(source,4);source.copy(captured,from,pointer,true);
        for(const context of this.contexts)for(const original of context.entryScopes())if(original.kind==='schema'||original.kind===scope.kind){
            this.inspectUse();const locations=original.resource===source.original.id?source.origins.get(original.pointer):source.foreignOrigins.get(original.resource+'#'+original.pointer);
            for(const at of [...locations??[]])if(at===pointer||at.startsWith(pointer+'/'))locations!.delete(at);
        }
        // The use retains its own native identity. The source target's typed
        // identities stay with their independent neutral owners.
        const locations=source.original.id===scope.resource?source.origins:source.foreignOrigins;
        const id=source.original.id===scope.resource?scope.pointer:scope.resource+'#'+scope.pointer;
        locations.set(id,new Set([pointer]));
    }

    /** Retiring an unapplied assertion does not authorize deleting its exact
     * enum/default/extension data. Keep those values as literal annotations in
     * a neutral standard Schema Object, through the common reservation and CST
     * provenance path. Reference-looking members remain literal data. */
    retainLiteralValue(origin:SourceLocation,source:SourcePlan,pointer:string,label='retired_value',anonymous=false):SourceLocation {
        const owner=anonymous?this.reserveSchema(origin,label):this.reserve(origin,label,JSON.stringify([origin.resource,origin.pointer]));
        this.admit(source,4);this.admit(owner.source,4);
        owner.source.set(owner.location.pointer,{});
        const location={...owner.location,pointer:owner.location.pointer+'/x-busyapi-retained-value'};
        owner.source.copy(source,pointer,location.pointer,true);source.remove(pointer,true,false);
        owner.source.presentationChanges.push(owner.location.pointer);return location;
    }

    /** Retired native syntax needs an output only for an actual independent
     * Schema use. YAML aliases keep their values through SourcePlan ownership. */
    retireNativeField(origin:GraphScope,source:SourcePlan,pointer:string,context:ReferenceGraph):void {
        const parent=origin.pointer.slice(0,origin.pointer.lastIndexOf('/')),owner=context.scopeAs(origin.resource,parent,origin.kind);
        if(!owner)throw new SourceError('migration.owners.field-context','A retired field requires its captured native owner');
        this.recordFieldEffect(context,owner,origin.pointer.slice(parent.length),{kind:'omit'});
        const schema=context.scopeAs(origin.resource,origin.pointer,'schema');
        if(schema&&context.isEntryUse(schema))this.move(schema,source,pointer,'native_field',{context});
        else source.remove(pointer);
    }

    /** Reserve the actual final historical/documentation occurrences. The
     * emitter publishes them together; no empty array slot or copied working
     * document is materialized merely to discover its coordinates. */
    planNativeHistory(origin:SourceLocation,captured:SourceDocument,pointer:string,label:string,context?:ReferenceGraph):MigrationPlannedHistory {
        const writes:{source:SourceLocation;value:unknown}[]=[],copies:MigrationPlannedHistory['copies'][number][]=[];
        const output=this.generatedResource(captured.format,false),retained=this.reserveLocation(output,'',label,JSON.stringify([origin.resource,origin.pointer]));
        writes.push({source:retained,value:capturedMigrationSyntax(captured,pointer)});
        const contexts=context?[...this.contexts,context]:this.contexts,excluded=new Set<string>();
        for(const entry of contexts)for(const edge of entry.entryReferences()){
            this.inspectUse();if(edge.resource!==origin.resource||!inside(edge.pointer,origin.pointer))continue;
            excluded.add(retained.pointer+edge.pointer.slice(origin.pointer.length)+'/'+escape(edge.keyword));
        }
        copies.push({source:{resource:captured.id,pointer},output:retained,excluded,captured});
        const descriptions=new Set<string>();
        for(const entry of contexts)for(const scope of entry.entryScopes()){
            this.inspectUse();if(scope.resource!==origin.resource||!inside(scope.pointer,origin.pointer))continue;
            const value=entry.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
            if(typeof value?.description!=='string'||!richTextField(scope.kind,scope.family,value,'description',segments(scope.pointer).at(-1)??'',entry.allowsReference(scope)))continue;
            const id=JSON.stringify([entry.root,scope.resource,scope.pointer]);if(descriptions.has(id))continue;descriptions.add(id);
            const root=pointer+scope.pointer.slice(origin.pointer.length),from=root+'/description';if(!captured.dataNode(from))continue;
            const target=this.sources.get(entry.root)!,family=target.doc.dataNode('/swagger')?.value==='2.0'?'2.0':entry.family;
            const location=this.reserveLocation(target,componentLocation('schemas',family)!,label+'_documentation',id);
            writes.push({source:location,value:migrationMappingSyntax(new Map([['description',capturedMigrationSyntax(captured,from)]]),target.doc.format,target.doc.newline)});
            copies.push({source:{resource:captured.id,pointer:from},output:{...location,pointer:location.pointer+'/description'},captured},
                {source:{resource:captured.id,pointer:root},output:location,shallow:true,captured});
        }
        return {writes,copies};
    }
    planPreservedOccurrence(scope:GraphScope,captured:SourceDocument,pointer:string,label:string,layout:MigrationOwnerLayout,context:ReferenceGraph):MigrationPlannedHistory {
        const schema=layout==='array-item',output=schema?this.generatedResource(captured.format,true):this.sources.get(context.root)!;
        if(schema&&output.doc.id===captured.id&&/^\/allOf\/\d+$/.test(pointer))return {writes:[],copies:[]};
        const container=schema?'/allOf':componentLocation('responses',output.doc.dataNode('/swagger')?.value==='2.0'?'2.0':context.family)!;
        const root=this.reserveLocation(output,container,label,JSON.stringify([scope.resource,scope.pointer]));
        const location=schema?root:{...root,pointer:root.pointer+'/headers/Header'};
        return {writes:schema?[]:[{source:{...root,pointer:root.pointer+'/description'},value:''}],copies:[{
            source:{resource:captured.id,pointer},output:location,emit:true,scope,context,
        }]};
    }
    bindEmittedOccurrence(scope:GraphScope,context:ReferenceGraph,source:SourceLocation,output:SourceLocation,additional=false):void {
        if(source.resource===scope.resource&&source.pointer!==scope.pointer&&source.pointer.startsWith(scope.pointer+'/')){
            this.rememberFieldUse(context.root,scope,source,output);return;
        }
        if(additional)this.rememberAdditionalUse(context.root,scope,output);
        else {this.rememberEntry(context.root,scope,output);this.rememberContext(context.root,scope,output,false);}
    }
    emittedCoordinates(source:SourcePlan,pointers:Iterable<string>):void {
        for(const pointer of pointers)this.rememberMaterialCoordinates(source,pointer);
    }

    /** A retired native object is history, so its former typed locators must
     * not be repaired inside the literal copy. Independent live consumers
     * retain their own provenance and continue through ordinary edge repair. */
    retainNativeHistory(origin:SourceLocation,source:SourcePlan,pointer:string,label:string,context?:ReferenceGraph):SourceLocation {
        const captured=source.fork();
        const retained=this.retainLiteralValue(origin,source,pointer,label,true);
        const output=this.sources.get(retained.resource)!;
        const contexts=context?[...this.contexts,context]:this.contexts;
        for(const context of contexts)for(const edge of context.entryReferences()){
            this.inspectUse();
            if(edge.resource!==origin.resource||edge.pointer!==origin.pointer&&!edge.pointer.startsWith(origin.pointer+'/'))continue;
            const field=retained.pointer+edge.pointer.slice(origin.pointer.length)+'/'+escape(edge.keyword);
            for(const locations of output.originSets())locations.delete(field);
        }
        // Descriptions keep a rendered standard Schema Object owner as well
        // as their exact historical spelling. This preserves relative links
        // through the existing Markdown relocation/proof, without interpreting
        // reference-looking data in the historical object.
        const descriptions=new Set<string>();
        for(const context of contexts)for(const scope of context.entryScopes()){
            this.inspectUse();
            if(scope.resource!==origin.resource||scope.pointer!==origin.pointer&&!scope.pointer.startsWith(origin.pointer+'/'))continue;
            const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
            if(typeof value?.description!=='string'||!richTextField(scope.kind,scope.family,value,'description',segments(scope.pointer).at(-1)??'',context.allowsReference(scope)))continue;
            const id=JSON.stringify([context.root,scope.resource,scope.pointer]);if(descriptions.has(id))continue;descriptions.add(id);
            const from=pointer+scope.pointer.slice(origin.pointer.length)+'/description';
            if(!captured.doc.dataNode(from))continue;
            const family=this.sources.get(context.root)!.doc.dataNode('/swagger')?.value==='2.0'?'2.0':context.family;
            const owner=this.reserve(scope,label+'_documentation',id,{resource:context.root,pointer:componentLocation('schemas',family)!},true);
            this.admit(owner.source,4);
            owner.source.set(owner.location.pointer,{});
            owner.source.copy(captured,from,owner.location.pointer+'/description',true);
            const root=pointer+scope.pointer.slice(origin.pointer.length);
            captured.own(root,false);owner.source.associate(captured,root,owner.location.pointer);
            this.rememberMaterialCoordinates(owner.source,owner.location.pointer);
        }
        return retained;
    }

    /** An assertion variant has new schema identities but retains the source
     * fields' exact data/rendering provenance. Existing references continue to
     * select the neutral schemas; the caller explicitly selects the variant.
     * All fixed references use captured targets and current CST coordinates. */
    assertionVariant(context:ReferenceGraph,scope:GraphScope,source:SourcePlan,pointer:string,label:string,targetFamily:string,
        removed:readonly string[]=[],properties:readonly string[]=[]):SourceLocation {
        const captured=source.fork();
        const variant=this.separate({...scope,pointer},label,{captured,identity:JSON.stringify([scope.resource,scope.pointer,label])}).location;
        const output=this.sources.get(variant.resource)!;
        for(const field of logicalSourcePointers(captured.doc))if(field===pointer||field.startsWith(pointer+'/')){
            this.inspectUse();output.associate(captured,field,variant.pointer+field.slice(pointer.length));
        }
        const inside=(at:string)=>at===variant.pointer||at.startsWith(variant.pointer+'/');
        const capturedField=(origin:SourceLocation)=>{
            const fields=origin.resource===captured.original.id?captured.origins.get(origin.pointer):captured.foreignOrigins.get(origin.resource+'#'+origin.pointer);
            return [...fields??[]].find(field=>field.startsWith(pointer+'/'));
        };
        // Schema-target provenance is intentionally neutral. Metadata fields
        // retain both copies for exact-data and Markdown/URI proofs.
        for(const schema of context.entryScopes())if(schema.kind==='schema'&&schema.resource===scope.resource&&
            (schema.pointer===scope.pointer||schema.pointer.startsWith(scope.pointer+'/'))){
            this.inspectUse();
            const locations=variant.resource===schema.resource?output.origins.get(schema.pointer):output.foreignOrigins.get(schema.resource+'#'+schema.pointer);
            for(const at of [...locations??[]])if(inside(at))locations!.delete(at);
        }
        // Value schemas have independent resource/discriminator identities.
        // Guard and conjunct projections change their containing assertions,
        // so retain these untouched bodies through their neutral targets.
        const valueSchemas:{scope:GraphScope;pointer:string}[]=[];
        for(const schema of context.entryScopes())if(schema.kind==='schema'&&schema.resource===scope.resource&&
            schema.pointer.startsWith(scope.pointer+'/')){
            this.inspectUse();
            const valueApplication=context.schemaParentsOf(schema).some(parent=>parent.resource===schema.resource&&
                /^\/(?:properties\/[^/]*|patternProperties\/[^/]*|(?:prefixItems|items)\/\d+|items|additionalProperties|contains|unevaluatedItems|unevaluatedProperties|propertyNames)$/.test(schema.pointer.slice(parent.pointer.length)));
            if(!valueApplication)continue;
            // Ordinary lowering can retire an inactive, unreferenced value
            // schema. Only bodies still copied into this variant need a
            // neutral reference; absence is not an ambiguous surviving owner.
            if(capturedField(schema)===undefined)continue;
            const material=this.uniqueLocation(schema);
            if(material.source===source&&material.location.pointer.startsWith(pointer+'/')&&
                captured.doc.dataNode(material.location.pointer)?.kind==='object')valueSchemas.push({scope:schema,pointer:material.location.pointer});
        }
        const retained:string[]=[];
        for(const child of valueSchemas.sort((a,b)=>a.pointer.length-b.pointer.length)){
            if(retained.some(parent=>child.pointer.startsWith(parent+'/')))continue;
            const destination=variant.pointer+child.pointer.slice(pointer.length);
            if(!output.doc.dataNode(destination))continue;
            this.referenceUse(output,destination,{resource:source.doc.id,pointer:child.pointer});
            output.set(destination+'/$ref',this.reference({resource:source.doc.id,pointer:child.pointer},targetFamily));
            retained.push(child.pointer);
        }
        for(const reference of context.entryReferences())if(reference.kind==='schema'&&!reference.connection&&
            reference.resource===scope.resource&&(reference.pointer===scope.pointer||reference.pointer.startsWith(scope.pointer+'/'))&&
            ['$ref','$dynamicRef'].includes(reference.keyword)){
            this.inspectUse();
            if(reference.resolution!=='resolved')throw new SourceError('migration.owners.variant-reference','An assertion variant needs a resolved captured schema reference');
            if(projectSchemaReference(reference).state!=='fixed')throw new SourceError('migration.owners.variant-dynamic','An assertion variant needs a proved fixed schema reference');
            const field=capturedField({resource:reference.resource,pointer:reference.pointer+'/'+escape(reference.keyword)});
            if(field===undefined||!field.startsWith(pointer+'/'))continue;
            if(retained.some(parent=>field.startsWith(parent+'/')))continue;
            const destinations:SourceLocation[]=[];
            for(const [resource,current]of this.sources){
                const pointers=resource===reference.targetResource?current.origins.get(reference.targetPointer!):
                    current.foreignOrigins.get(reference.targetResource+'#'+reference.targetPointer!);
                for(const pointer of pointers??[])destinations.push({resource,pointer});
            }
            const unique=new Map(destinations.map(at=>[JSON.stringify([at.resource,at.pointer]),at]));
            if(unique.size!==1)throw new SourceError('migration.owners.variant-target','An assertion variant needs one neutral captured target');
            this.admit(output);output.set(variant.pointer+field.slice(pointer.length),this.reference([...unique.values()][0],targetFamily));
        }
        for(const occurrence of documentUriOccurrences(context))if(occurrence.scope.resource===scope.resource&&
            (occurrence.pointer===scope.pointer||occurrence.pointer.startsWith(scope.pointer+'/'))){
            const field=capturedField({resource:occurrence.scope.resource,pointer:occurrence.pointer});
            if(field!==undefined&&field.startsWith(pointer+'/')&&!retained.some(parent=>field.startsWith(parent+'/'))){
                this.admit(output);output.set(variant.pointer+field.slice(pointer.length),resolveUri(occurrence.value,documentUriBase(context,occurrence.scope)).href);
            }
        }
        for(const suffix of removed){
            const field=variant.pointer+suffix,parent=field.slice(0,field.lastIndexOf('/'));
            this.admit(output,2);output.remove(field,true,true,true);
            if(output.doc.dataNode(parent)?.kind==='array'&&!output.doc.dataNode(parent)!.children.size)output.remove(parent,true,true,true);
        }
        if(properties.length){
            this.admit(output);output.set(variant.pointer+'/properties',Object.fromEntries(properties.map(name=>[name,{}])));
        }
        return variant;
    }

    /** A projected applicator deliberately selects a specialized target.
     * Its neutral original remains the captured reference consumer; keep the
     * replacement out of ordinary neutral-target reference repair. */
    replaceAssertionReference(variant:SourceLocation,origin:SourceLocation,target:SourceLocation,family:string):void {
        const source=this.sources.get(variant.resource)!;
        const locations=origin.resource===variant.resource?source.origins.get(origin.pointer):
            source.foreignOrigins.get(origin.resource+'#'+origin.pointer);
        const fields=[...locations??[]].filter(field=>field.startsWith(variant.pointer+'/'));
        if(fields.length!==1)throw new SourceError('migration.owners.projection-reference','A projected reference requires one local captured applicator');
        this.admit(source);source.set(fields[0],this.reference(target,family));locations!.delete(fields[0]);
    }

    /** A named security connection in a foreign native owner must select the
     * same definition in every entry. Bare Reference Object aliases retain
     * native definitions; an explicitly proved common concrete representation
     * uses the same CST-copy/provenance owner when family substitution is barred.
     * Names and CST work still pass through the common reservation boundary. */
    securityAlias(containers:readonly SourceLocation[],target:SourceLocation,identity:string,
        excludedNames:ReadonlySet<string>,definition?:Readonly<{scope:GraphScope;origin:GraphScope;captured:SourcePlan}>):string {
        const previous=this.connectionAliases.get(identity);if(previous!==undefined)return previous;
        let name:string|undefined;
        for(const container of containers){
            this.inspectUse();const source=this.sources.get(container.resource)!;
            const excluded=new Set([...excludedNames,...this.connectionNames]);
            const at=definition?this.separate(definition.scope,'security_owner',{
                container,captured:definition.captured,identity,excludedNames:excluded}).location:
                this.allocate(source,container.pointer,'security_owner',identity,excluded);
            const selected=segments(at.pointer).at(-1)!;
            if(name!==undefined&&name!==selected)
                throw new SourceError('migration.owners.connection-name','No common collision-free security alias name is available');
            name=selected;
            if(definition){
                this.rememberAdditionalUse(container.resource,definition.scope,at);
                if(definition.origin.resource!==definition.scope.resource||definition.origin.pointer!==definition.scope.pointer)
                    this.rememberAdditionalUse(container.resource,definition.origin,at);
            }else{
                this.admit(source);source.set(at.pointer,{$ref:target.resource+pointerFragment(target.pointer)});
                for(const pointer of [at.pointer,at.pointer+'/$ref'])source.origins.set(pointer,new Set([pointer]));
            }
            source.presentationChanges.push(at.pointer);
        }
        if(name===undefined)throw new SourceError('migration.owners.connection-name','A security alias needs captured native entry containers');
        this.connectionAliases.set(identity,name);return name;
    }

    private materialOwner(reservation:{source:SourcePlan;location:SourceLocation},layout:MigrationOwnerLayout|undefined):{
        source:SourcePlan;location:SourceLocation;
    } {
        const suffix=layout==='response-header'?'/headers/Header':'';
        if(layout==='response-header'){
            this.admit(reservation.source,8);reservation.source.set(reservation.location.pointer,
                {description:'',headers:{Header:{}}});
        }
        return {...reservation,
            location:{...reservation.location,pointer:reservation.location.pointer+suffix}};
    }

    move(origin:SourceLocation,source:SourcePlan,pointer:string,label:string,
        options:Readonly<{layout?:'array-item'|'response-header';context?:ReferenceGraph;container?:SourceLocation}>={}):SourceLocation {
        const context=options.context??this.graph;
        const schemaOnly=options.layout==='array-item'||('kind' in origin?origin.kind==='schema':context.scopeAs(origin.resource,origin.pointer,'schema')!==undefined);
        const directSchema=schemaOnly;
        // A Schema already allocated at its final anonymous slot needs no
        // second hoist. Reallocating it would shift its own array coordinates.
        if(directSchema&&this.generatedResource(source.doc.format,true)===source&&/^\/allOf\/\d+$/.test(pointer))
            return {resource:source.doc.id,pointer};
        const kind=options.layout==='response-header'?'header':'kind' in origin&&typeof origin.kind==='string'?origin.kind:'schema';
        const captured=context.scopeAs(origin.resource,origin.pointer,kind);
        const namespaces=new Set<string>([context.root]);
        for(const graph of this.contexts){
            const use=captured&&graph.scopeAs(origin.resource,origin.pointer,captured.kind);
            if(use&&graph.isEntryUse(use))namespaces.add(graph.root);
        }
        for(const [id,uses]of this.entryUses)if(uses.some(use=>use.location.resource===source.doc.id&&use.location.pointer===pointer)){
            const [namespace]=JSON.parse(id) as string[];
            if(this.contexts.some(graph=>graph.root===namespace))namespaces.add(namespace);
        }
        let uris=this.documentUris.get(context);
        if(!uris){uris=[...documentUriOccurrences(context)];this.documentUris.set(context,uris);}
        for(const occurrence of uris){
            this.inspectUse();
            if(occurrence.scope.resource!==origin.resource||occurrence.scope.kind==='server'||
                occurrence.scope.pointer!==origin.pointer&&!occurrence.scope.pointer.startsWith(origin.pointer+'/'))continue;
            const at=source.current(occurrence.pointer,origin.resource);
            if(at===undefined||at!==pointer&&!at.startsWith(pointer+'/')||source.doc.dataNode(at)?.value!==occurrence.value)continue;
            const absolute=resolveUri(occurrence.value,documentUriBase(context,occurrence.scope)).href;
            if(absolute!==occurrence.value){this.admit(source);source.set(at,absolute);}
        }
        // A converter can retain the actual entry namespace when hoisting an
        // independently consumed fragment. The existing allocator and storage
        // layout still own its reservation and exact CST provenance.
        const destination=options.container??(options.context&&!directSchema?{resource:context.root,pointer:componentLocation(options.layout==='response-header'?'responses':'schemas',
            this.graph.specifications.has(context.root)&&this.sources.get(context.root)!.doc.dataNode('/swagger')?.value==='2.0'?'2.0':context.family)!}:undefined);
        const owner=this.materialOwner(this.reserve(origin,label,JSON.stringify([origin.resource,origin.pointer]),destination,schemaOnly),directSchema?undefined:options.layout);
        this.admit(source,8);
        if(owner.source!==source){
            this.admit(owner.source,8);
            // Crossing a physical document is a genuine URI-base boundary.
            // Capture only typed fields of this moved occurrence; literals
            // retain their exact bytes. Final publication still emits their
            // reviewed output addresses through the common association.
            for(const reference of context.entryReferences()){
                if(reference.resolution!=='resolved'||reference.resource!==origin.resource||
                    reference.pointer!==origin.pointer&&!reference.pointer.startsWith(origin.pointer+'/'))continue;
                if(reference.connection&&reference.connection!=='operationRef'&&
                    !(reference.connection==='discriminator'&&reference.targetUri!==undefined))continue;
                const at=source.current(reference.pointer+'/'+escape(reference.keyword),origin.resource);
                if(at===undefined||at!==pointer&&!at.startsWith(pointer+'/')||source.doc.dataNode(at)?.value!==reference.value)continue;
                const target=this.entryOwner(context.root,{resource:reference.targetResource!,pointer:reference.targetPointer!},reference.kind);
                const current=this.uniqueLocation(target).location;
                const value=reference.keyword==='$dynamicRef'&&reference.dynamic?resolveUri(reference.value,reference.base).href:
                    current.resource+pointerFragment(current.pointer);
                if(value!==reference.value){this.admit(source);source.set(at,value);}
            }
        }
        // Layouts reserve a generated empty material slot. CST copy/move
        // requires an absent destination; release only that fresh placeholder.
        if(options.layout&&!directSchema&&owner.source.doc.dataNode(owner.location.pointer)){
            this.admit(owner.source);owner.source.remove(owner.location.pointer);
        }
        if(owner.source===source){
            source.move(pointer,owner.location.pointer,true,directSchema&&this.reserved.has(JSON.stringify([owner.location.resource,owner.location.pointer])));
            this.rememberMaterialCoordinates(source,owner.location.pointer);
        }
        else {this.copyInto(source,pointer,owner.location,true);source.remove(pointer,true,false);}
        owner.source.presentationChanges.push(owner.location.pointer);
        if(captured)for(const namespace of namespaces){
            this.rememberEntry(namespace,captured,owner.location);
            this.rememberContext(namespace,captured,owner.location,false);
        }
        return owner.location;
    }

    /** A typed use can refer to its retained material owner. Retire the old
     * child fields before installing the locator: their provenance belongs to
     * the material schema, never to this newly generated reference. */
    referenceUse(source:SourcePlan,pointer:string,target:SourceLocation):void {
        for(const locations of source.originSets())for(const at of [...locations]){
            this.inspectUse();if(at!==pointer&&(at.startsWith(pointer+'/')))locations.delete(at);
        }
        this.admit(source);source.set(pointer,{$ref:target.resource+pointerFragment(target.pointer)});
        source.origins.set(pointer+'/$ref',new Set([pointer+'/$ref']));
    }

    /** A separately interpreted use has its own conversion coordinates. Keep
     * its original provenance for review, without making later reference repair
     * choose between the structural/data owner and the schema copy. The caller
     * composes this relation with the final coordinates after conversion. */
    separate(origin:GraphScope,label:string,options:Readonly<{
        container?:SourceLocation;captured?:SourcePlan;identity?:string;
        layout?:MigrationOwnerLayout;
        operationSlot?:MigrationOperationSlot;
        retained?:readonly GraphScope[];
        excludedNames?:ReadonlySet<string>;
    }>={}):Readonly<{
        location:SourceLocation;provenance:ReadonlyMap<string,SourceLocation>;
    }> {
        const {container,captured,layout,identity=JSON.stringify([origin.resource,origin.pointer]),retained=[]}=options;
        if(layout==='array-item'&&(origin.kind!=='schema'||!container||!['2.0','3.0','3.1','3.2'].includes(origin.family)))
            throw new SourceError('migration.owners.layout','An anonymous array-item owner requires a compatible native Schema Object container');
        if(layout==='response-header'&&(!container||origin.kind!=='header'||
            container.pointer!==componentLocation('responses',origin.family)||this.graph.specifications.get(container.resource)?.family!==origin.family))
            throw new SourceError('migration.owners.layout','A Header owner requires a compatible Response component container');
        const input=captured??this.sources.get(origin.resource)!;
        const reservation=container?{source:this.sources.get(container.resource)!,location:this.allocate(
            this.sources.get(container.resource)!,container.pointer,label,identity,options.excludedNames)}:this.reserve(origin,label,identity);
        // Restricted Schema Objects have no $defs storage. A fresh array's
        // item is an anonymous Schema Object without becoming a property or an
        // allOf model. Consumers address the item directly, never the wrapper.
        // The shared reservation and exact CST copy own these native layouts.
        const owner=this.materialOwner(reservation,!container&&origin.kind==='schema'?undefined:layout);
        this.admit(input,8);if(owner.source!==input)this.admit(owner.source,8);
        if(layout&&container&&owner.source.doc.dataNode(owner.location.pointer)){
            this.admit(owner.source);owner.source.remove(owner.location.pointer);
        }
        this.copyInto(input,origin.pointer,owner.location,true);
        if(options.operationSlot?.parameters?.length){
            // A directly referenced Operation need not admit its lexical Path
            // Item to the graph. Bind only unoverridden inherited parameters
            // locally, through references to their existing material owners.
            const parameters=owner.location.pointer+'/parameters';
            if(!owner.source.doc.dataNode(parameters))owner.source.set(parameters,[]);
            for(const parameter of options.operationSlot.parameters){
                this.admit(owner.source);owner.source.set(parameters+'/'+owner.source.doc.dataNode(parameters)!.children.size,
                    {$ref:parameter.resource+pointerFragment(parameter.pointer)});
            }
        }
        const servers=options.operationSlot?.servers;
        if(servers){
            const pointer=owner.location.pointer+'/servers';this.admit(owner.source,4);
            if(servers.source&&servers.pointer!==undefined)owner.source.copy(servers.source,servers.pointer,pointer);
            else owner.source.set(pointer,servers.urls.map(url=>({url})));
            for(const [index,url]of servers.urls.entries())owner.source.set(pointer+'/'+index+'/url',url);
        }
        const retainedPointers:string[]=[];
        for(const material of retained){
            this.inspectUse();
            if(material.resource!==origin.resource||material.pointer===origin.pointer||!material.pointer.startsWith(origin.pointer+'/'))
                throw new SourceError('migration.owners.retained','A retained material schema must be a captured child of this occurrence');
            const pointer=owner.location.pointer+material.pointer.slice(origin.pointer.length);
            retainedPointers.push(pointer);this.referenceUse(owner.source,pointer,material);
        }
        const inside=(at:string)=>at===owner.location.pointer||at.startsWith(owner.location.pointer+'/');
        for(const locations of owner.source.originSets())for(const at of [...locations])if(inside(at))locations.delete(at);
        const provenance=new Map<string,SourceLocation>();
        for(const pointer of logicalSourcePointers(owner.source.doc))if(inside(pointer)){
            owner.source.origins.set(pointer,new Set([pointer]));
            // The forwarding use has new fields and no copied resource
            // identity. Original child targets/candidates stay with the
            // retained material owner, not with an anonymous reference shell.
            if(!retainedPointers.some(parent=>{this.inspectUse();return pointer===parent||pointer.startsWith(parent+'/');}))
                provenance.set(origin.pointer+pointer.slice(owner.location.pointer.length),{...owner.location,pointer});
        }
        owner.source.presentationChanges.push(reservation.location.pointer);
        return {location:owner.location,provenance};
    }
}

type UseOriginKind='reference'|'description'|'uri'|'target'|'resource';
type SemanticOrigin={
    namespace:string;kind:string;field:UseOriginKind;locations:readonly SourceLocation[];
};

/** Entry/role-qualified semantic provenance across conversion stages. This
 * is a view of the common material-owner relation and SourcePlan's CST
 * coordinates, not another resolver. Literal/history provenance stays intact
 * for exact source review, while each semantic proof follows its own entry. */
export class MigrationSemanticOrigins {
    private readonly records=new Map<string,SemanticOrigin>();
    private work=0;
    constructor(graphs:readonly ReferenceGraph[]){
        const add=(graph:ReferenceGraph,location:SourceLocation,kind:string,field:UseOriginKind)=>{
            this.inspect();const id=this.key(graph.root,location,kind);
            const previous=this.records.get(id);
            if(previous){
                if(field==='resource'&&previous.field==='target'){previous.field='resource';return;}
                if(field==='target'&&previous.field==='resource')return;
                if(previous.field!==field)throw new SourceError('migration.owners.connection-context','One typed coordinate has conflicting semantic field and target roles');
                return;
            }
            this.records.set(id,{namespace:graph.root,kind,field,locations:[location]});
        };
        for(const graph of graphs)for(const reference of graph.entryReferences()){
            this.inspect();if(reference.resolution!=='resolved')continue;
            const owner=graph.referenceOwner(reference);if(!owner)continue;
            add(graph,{resource:reference.resource,pointer:reference.pointer+'/'+escape(reference.keyword)},owner.kind,'reference');
            add(graph,{resource:reference.targetResource!,pointer:reference.targetPointer!},reference.kind,'target');
            for(const candidate of reference.dynamic?.candidates??[])add(graph,candidate,'schema','target');
        }
        // Resource and operation-media proofs need every captured member,
        // including unused definitions and operations without incoming Links.
        // Typed provenance uses the same relation as reference targets.
        for(const graph of graphs)for(const scope of graph.entryScopes()){
            if(['schema','path-item','operation','parameter','header','request-body','response','media','example','security-array','security-requirement'].includes(scope.kind))
                add(graph,scope,scope.kind,'target');
            const value=graph.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
            for(const name of ['description',...documentUriFields(scope,value)]){
                if(typeof value?.[name]!=='string'||name==='description'&&!richTextField(scope.kind,scope.family,value,name,segments(scope.pointer).at(-1)??'',graph.allowsReference(scope)))continue;
                add(graph,{resource:scope.resource,pointer:scope.pointer+'/'+escape(name)},scope.kind,name==='description'?'description':'uri');
                add(graph,scope,scope.kind,'target');
            }
        }
        // Entering a resource publishes its declarations even when a sibling
        // anchor's assertions are not selected by this entry. Keep metadata
        // endpoints in the same occurrence relation without activating them.
        for(const graph of graphs)for(const resource of capturedSchemaResources(graph).values()){
            if(resource.boundary)add(graph,resource.boundary,'schema','resource');
            for(const scope of [...resource.anchors.values(),...resource.dynamicAnchors.values()])add(graph,scope,'schema','resource');
        }
    }
    private inspect():void {
        if(++this.work>2000000)throw new SourceError('limit.migration.owners','Semantic ownership exceeds 2000000 captured provenance states');
    }
    private key(namespace:string,location:SourceLocation,kind:string):string {
        return JSON.stringify([namespace,location.resource,location.pointer,kind]);
    }
    locations(namespace:string,origin:SourceLocation,scope:GraphScope|undefined):readonly SourceLocation[] {
        this.inspect();return scope?this.records.get(this.key(namespace,origin,scope.kind))?.locations??[]:[];
    }
    projectLocations(project:(location:SourceLocation)=>readonly SourceLocation[]):void {
        for(const record of this.records.values()){
            this.inspect();const locations=new Map<string,SourceLocation>();
            for(const location of record.locations)for(const current of project(location)){
                this.inspect();locations.set(JSON.stringify([current.resource,current.pointer]),current);
            }
            record.locations=[...locations.values()];
        }
    }
    /** Project surviving typed fields after actual structural edits. The next
     * family capture has a new CST coordinate space; literal review provenance
     * cannot select a semantic copy or authorize a changed native field kind. */
    advance(graphs:readonly ReferenceGraph[],owners:MigrationSchemaOwners,
        current:ReadonlyMap<string,readonly SourceLocation[]>):void {
        const contexts=new Map(graphs.map(graph=>[graph.root,graph]));
        const fields=new Map<string,GraphScope>();
        for(const graph of graphs)for(const reference of graph.entryReferences()){
            this.inspect();const owner=graph.referenceOwner(reference);if(!owner)continue;
            const pointer=reference.pointer+'/'+escape(reference.keyword);
            fields.set(this.key(graph.root,{resource:reference.resource,pointer},owner.kind),owner);
        }
        for(const record of this.records.values()){
            this.inspect();const graph=contexts.get(record.namespace);
            if(!graph){record.locations=[];continue;}
            const locations=new Map<string,SourceLocation>();
            for(const location of record.locations){
                this.inspect();let scope:GraphScope|undefined;
                if(record.field==='target'||record.field==='resource')scope=graph.scopeAs(location.resource,location.pointer,record.kind);
                else if(record.field==='reference'){
                    scope=fields.get(this.key(record.namespace,location,record.kind));
                    // A proved finite 3.2 defaultMapping lowers into ordinary
                    // discriminator mapping entries. Both are schema dispatch
                    // connections; retain the exact field/target proof through
                    // the native container-role transition on later stages.
                    if(!scope&&record.kind==='discriminator')scope=fields.get(this.key(record.namespace,location,'discriminator-map'));
                }
                else{
                    const pointer=location.pointer.slice(0,location.pointer.lastIndexOf('/')),name=segments(location.pointer).at(-1)!;
                    const value=graph.docs.get(location.resource)!.dataNode(pointer)?.value;
                    // Query the canonical field capability at this retained
                    // occurrence; rebuilding an all-document value registry
                    // would duplicate its scopes and URI/authoring definitions.
                    const candidates=typeof value?.[name]!=='string'?[]:graph.scopesAt(location.resource,pointer).filter(scope=>graph.isEntryUse(scope)&&
                        (record.field==='uri'?documentUriFields(scope,value).includes(name):name==='description'&&
                            richTextField(scope.kind,scope.family,value,name,segments(scope.pointer).at(-1)??'',graph.allowsReference(scope))));
                    const matching=candidates.filter(scope=>{this.inspect();return scope.kind===record.kind;});
                    const choices=matching.length?matching:candidates;
                    if(choices.length>1){
                        const range:Range=graph.docs.get(location.resource)!.dataNode(location.pointer)?.range??[0,0];
                        throw new SourceError('migration.owners.field-context','This converted field still has multiple rendered or URI owners',range,'unsupported',{...location,range});
                    }
                    // Explicit CST movement can change a native object kind,
                    // such as a body parameter becoming a Request Body. A
                    // unique actual field capability owns the next stage.
                    scope=choices[0];
                }
                if(!scope||record.field!=='resource'&&!graph.isEntryUse(scope))continue;
                for(const mapped of owners.entryLocations(record.namespace,location,scope,current)){
                    this.inspect();locations.set(JSON.stringify([mapped.resource,mapped.pointer]),mapped);
                }
            }
            record.locations=[...locations.values()];
        }
    }
}
