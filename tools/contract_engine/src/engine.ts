import {externalExampleRequests,externalExampleRevision} from './external_examples';
import {swaggerServerContextRevision,swaggerServerRelationships} from './swagger_servers';
import {schemaTypeChoices,sameSchemaTypeChoices,allowedSchemaType} from './schema_type_choices';
import {swaggerSchemaRulesRevision,swaggerNativeMetaView} from './swagger_schema_rules';
import {discriminatorContextRevision} from './discriminator_semantics';
import {multipartProjectionRevision} from './schema_reference_projection';
import { children, standardOperationMethods, hasSchemaReferenceSiblings } from './contexts';
import { ReferenceGraph, normalizeResourceUris, supportedSchemaDialect, referenceMarkdownContext, schemaRoleContextRevision,type GraphReference } from './reference_graph';
import { fieldsForScope, removableField, allowsExtensions, componentFamily, componentLocation, authoringFieldRevision, authoringRestrictions } from './authoring';
import {sameSchemaValueForms, allowsSchemaValue, schemaOccurrenceForms, schemaEntryForms} from './schema_value_forms';
import type {SchemaValueForms} from './schema_value_forms';
import { SourceDocument, SourceError, escape, segments, limits, type Node, type Range } from './document';
import {structuralEvaluator as ajv, structuralRevisions, structuralSchema} from './structural_schema';
import {specificationDeclaration, isNativeFamily, modernFamily, capabilitiesFor, dialectUriRevision} from './specification';
import {securityDesign, safeFinding} from './security_design';
import {schemaRoots,nestedSchemaBoundaries,schemaMetaView} from './schema_boundaries';
import {setDataSource} from './data_edit';
import {ParameterSemantics} from './parameter_semantics';
import {authoringRelationships} from './authoring_relationships';
import {serverContextRevision,serverRelationships} from './server_semantics';
import {restrictedSchemaIssues,restrictedSchemaRevision} from './restricted_schema';
import {securityRequirementIssues,securityRequirementValueRule} from './security_requirements';
import {formMediaIssues} from './form_semantics';
import {schemaInferenceSources} from './schema_inference';
import {referenceFieldAvailable} from './reference_choices';
import {mediaTypeIssues} from './media_validation';
import {documentUriRevision,documentUriRelationships} from './document_uris';
import {xmlContextRevision,xmlRelationships} from './xml_semantics';
import {collectionMemberNamePolicy,componentNamePolicy,reusableDefinitionPointer,responseStatusIssues,responseStatusNamePolicy,schemaDefinitionNamePolicy} from './member_names';
import {engineVersion} from './worker_response';
export {engineVersion,protocol} from './worker_response';
const versions = { engine: engineVersion, yaml: '2.9.0', ajv: '8.20.0', node: process.versions.node, openapiSchemas: structuralRevisions, externalExampleRules:externalExampleRevision, authoringFieldRules:authoringFieldRevision, swaggerSchemaRules:swaggerSchemaRulesRevision, markdownContextRules: '2', refactoringOwnershipRules: '1', xmlContextRules:xmlContextRevision, documentUriRules:documentUriRevision, dialectUriRules:dialectUriRevision, restrictedSchemaRules:restrictedSchemaRevision, serverRules:serverContextRevision, swaggerServerRules:swaggerServerContextRevision, multipartRules:multipartProjectionRevision, discriminatorRules:discriminatorContextRevision, schemaRoleRules:schemaRoleContextRevision };
export {createGraph,parseResource,type Resource} from './source_capture';
import {createGraph,parseResource,type Resource} from './source_capture';

/** Read-only capability for an explicit source ownership review. Logical alias
 * children remain non-editable until the captured review is applied. */
function yamlOwnershipProjection(doc:SourceDocument,pointer:string,kind:string) {
    const node=doc.nodes.get(pointer),data=node&&doc.dataNode(pointer);
    if(doc.format!=='yaml'||!node||!data||!doc.dataSyntaxSafe(pointer))return {};
    return {reviewedCopySource:{nodeKind:kind==='schema'&&typeof data.value==='boolean'?'boolean':data.kind},
        ...(doc.sharedNode(pointer,true)?{yamlOwnershipAvailable:true}:{})};
}

/** Specialized and generic Design surfaces share these captured definitions. */
function authoringFields(graph:ReferenceGraph,scope:ReturnType<ReferenceGraph['scope']>,node:Node|undefined) {
    const definitions=fieldsForScope(graph,scope,node?.value??{});
    return definitions.map(field=>{
        const child=node?.children.get(field.name);
        return {...field,present:!!child,
            ...(referenceFieldAvailable(graph,scope,field.name,definitions)?{referenceSelector:true}:{}),
            ...(child?.shared?{target:{shared:true}}:{})};
    });
}

type SourceProblem={resource:Resource;category:string;code:string;message:string;range?:Range;partial:boolean;severity:string};
/** Parsing and reference interpretation are shared by acquisition and feedback.
 * They do not run native structural, authoring, security or instance checks. */
function sourceDocuments(input:any,context?:ReturnType<typeof createGraph>) {
    if(input.resources.length>limits.resources)throw new SourceError('limit.resources','Dependency count exceeds the 2048-resource limit');
    const docs=new Map<string,SourceDocument>(),problems:SourceProblem[]=[];
    for(const resource of input.resources as Resource[])try{
        const doc=context?.docs.get(resource.id)??parseResource(resource);docs.set(resource.id,doc);
        for(const issue of doc.issues)problems.push({resource,category:'syntax',code:issue.code,message:issue.message,range:issue.range,partial:true,severity:'error'});
    }catch(error){
        const failure=error as SourceError,limited=failure.code?.startsWith('limit.')??false;
        problems.push({resource,category:limited?'openapi':'syntax',code:failure.code??'syntax',message:failure.message,range:failure.range,partial:limited,severity:limited?'warning':'error'});
    }
    return {docs,problems};
}
function sourceGraph(input:any,docs:ReadonlyMap<string,SourceDocument>,family:string) {
    return isNativeFamily(family)&&docs.size===input.resources.length
        ?createGraph({root:input.root,resources:input.resources},'ordinary',undefined,new Set<string>(input.unorderedAliases??[])).graph
        :ReferenceGraph.capture(docs,input.root,family,new Map(input.resources.map((resource:Resource)=>[resource.id,resource.aliases??[]])),[],[],new Set<string>(input.unorderedAliases??[]));
}
const acquisitionReference=(reference:GraphReference)=>({resource:reference.resource,pointer:reference.pointer,keyword:reference.keyword,kind:reference.kind,connection:reference.connection,
    resolution:reference.resolution,targetResource:reference.targetResource,candidateResources:reference.candidateResources});

/** Migration captures connected complete descriptions in their own entry
 * contexts. Discovery is separate from the selected root's native projection
 * and validity; Core retains its existing acquisition/approval boundary. */
function discoverEntries(input:{resources:Resource[];captureEntries:string[]},primary:ReferenceGraph) {
    const roots=[primary.root],queued=new Set(roots),references=new Map<string,ReturnType<typeof acquisitionReference>>(),examples=new Map<string,ReturnType<typeof externalExampleRequests>[number]>();
    let work=0,uses=0;
    const consider=(resource:string|undefined)=>{
        if(resource!==undefined&&primary.specifications.has(resource)&&!queued.has(resource)){
            if(roots.length>=256)throw new SourceError('limit.discovery.entries','Connected entry discovery exceeds 256 descriptions');
            queued.add(resource);roots.push(resource);
        }
    };
    for(const root of input.captureEntries){
        if(root===primary.root)continue;
        const doc=primary.docs.get(root);
        if(!doc||!primary.specifications.has(root))throw new SourceError('analysis.discovery.specification','A requested entry has no captured supported specification declaration',doc?.root.range??[0,0],'unsupported',{resource:root,pointer:'',range:doc?.root.range??[0,0]});
        consider(root);
    }
    for(let index=0;index<roots.length;index++){
        const root=roots[index],specification=primary.specifications.get(root);
        const graph=root===primary.root?primary:sourceGraph({...input,root},primary.docs,specification!.family);
        for(const scope of graph.entryScopes())if(++uses>200000){
            const range=primary.docs.get(scope.resource)!.dataNode(scope.pointer)!.range;
            throw new SourceError('limit.discovery.entries','Connected entry discovery exceeds 200000 semantic uses',range,'unsupported',{...scope,range});
        }
        for(const reference of graph.entryReferences()){
            if(++work>2000000)throw new SourceError('limit.discovery.entries','Connected entry discovery exceeds 2000000 references');
            const value=acquisitionReference(reference);
            references.set(JSON.stringify(value),value);consider(reference.resource);consider(reference.targetResource);
        }
        for(const request of externalExampleRequests(graph)){
            if(++work>2000000)throw new SourceError('limit.discovery.entries','Connected entry discovery exceeds 2000000 locators');
            examples.set(JSON.stringify(request),request);
        }
    }
    return {roots,references:[...references.values()],externalExamples:[...examples.values()]};
}
/** Dependency acquisition follows captured native reference roles. Literal
 * reference-looking data never becomes an IO request. The consumer chooses
 * which feedback/evaluation to run after Core has closed this acquisition. */
export function acquireSources(input:any) {
    if(input.captureEntries!==undefined&&(!Array.isArray(input.captureEntries)||input.captureEntries.length>128||input.captureEntries.some((root:unknown)=>typeof root!=='string')))throw new SourceError('analysis.discovery','Entry discovery requires at most 128 captured entry identities');
    if(input.unorderedAliases!==undefined&&(!Array.isArray(input.unorderedAliases)||input.unorderedAliases.length>256||new Set(input.unorderedAliases).size!==input.unorderedAliases.length||input.unorderedAliases.some((id:unknown)=>typeof id!=='string'||!input.resources.some((resource:Resource)=>resource.id===id))))throw new SourceError('resource.identity','Invalid configured alias resource set');
    const unorderedAliases=new Set<string>(input.unorderedAliases??[]);
    const configured=(input.resources as Resource[]).filter(resource=>unorderedAliases.has(resource.id));
    if(configured.reduce((sum,resource)=>sum+(resource.aliases?.length??0),0)>256)throw new SourceError('resource.limit','Configured aliases exceed 256 resource identities');
    for(const resource of configured){
        const values=resource.aliases;
        if(!Array.isArray(values)||!values.length||values.some(value=>typeof value!=='string'||value.length>65536)||new Set(values).size!==values.length)throw new SourceError('resource.identity','Invalid configured alias set');
        const normalized=normalizeResourceUris({values});
        if(normalized.uris.some((uri:string,index:number)=>uri!==values[index]))throw new SourceError('resource.identity','Configured aliases require canonical absolute identities');
    }
    const {docs,problems}=sourceDocuments(input),root=docs.get(input.root);
    const findings:any[]=problems.map(({resource,category,code,message,range})=>({resource:resource.id,category,code,...safeFinding(message,''),range:range??[0,0]}));
    if(!root)return {version:1,snapshot:input.snapshot,rootParsed:false,roots:[input.root],references:[],externalExamples:[],aliasOrders:[],findings};
    const declaration=specificationDeclaration(root.root.value),family=declaration.status==='supported'?declaration.specification.family:'';
    if(declaration.status!=='supported')findings.push({resource:root.id,category:'openapi',code:declaration.code,...safeFinding(declaration.message,declaration.pointer),range:root.dataNode(declaration.pointer)?.range??[0,0]});
    // A syntax edit can temporarily remove a declaration. Keep its physical
    // source editable, without turning an unordered key into a semantic base.
    const primaryPending=declaration.status!=='supported'||problems.some(problem=>problem.resource.id===input.root&&problem.category==='syntax');
    const pendingAliases=new Set(configured.filter(resource=>primaryPending||problems.some(problem=>problem.resource.id===resource.id&&problem.category==='syntax')).map(resource=>resource.id));
    const interpreted=pendingAliases.size?{...input,
        resources:(input.resources as Resource[]).map(resource=>pendingAliases.has(resource.id)?{...resource,aliases:[]}:resource),
        unorderedAliases:[...unorderedAliases].filter(id=>!pendingAliases.has(id)),
    }:input;
    const graph=sourceGraph(interpreted,docs,family);
    for(const issue of graph.issues)findings.push({resource:issue.resource,category:'openapi',code:issue.code,...safeFinding(issue.message,issue.pointer),range:docs.get(issue.resource)?.dataNode(issue.pointer)?.range??[0,0]});
    const requirements=input.captureEntries?discoverEntries(interpreted,graph):{roots:[input.root],references:graph.entryReferences().map(acquisitionReference),externalExamples:externalExampleRequests(graph)};
    const aliasOrders=configured.map(resource=>{
        if(pendingAliases.has(resource.id))return {resource:resource.id,aliases:[]};
        const retrieval=graph.retrievals.get(resource.id);
        if(!retrieval)throw new SourceError('resource.base.ambiguous','Configured identities require a parsed resource before selecting a retrieval base');
        return {resource:resource.id,aliases:[retrieval,...resource.aliases!.filter(value=>value!==retrieval).sort()]};
    });
    return {...requirements,version:1,snapshot:input.snapshot,rootParsed:true,aliasOrders,findings};
}
export function analyse(input: any, context?: ReturnType<typeof createGraph>) {
    const started = performance.now();
    const {docs,problems}=sourceDocuments(input,context),findings: any[] = [], references: any[] = [], operations: any[] = [], components: any[] = [];
    let complete = true, supported = true;
    const diagnostic = (r: Resource, category: string, code: string, message: string, pointer = '', range?: any, severity = 'error', incomplete = false) => {
        const doc=docs.get(r.id),authored=doc?.nodes.get(pointer),source=authored??doc?.dataNode(pointer);
        const physical=source?.pointer??pointer;
        findings.push({ version: 1, category, code, severity, ...safeFinding(message,physical), resource: r.id, root:input.root, range: range ?? source?.range ?? [0, 0], engine: 'busyapi', engineVersion, producer:'busyapi',producerVersion:engineVersion, snapshot: input.snapshot,
            ...(incomplete?{incomplete:true}:{}),
            ...(physical!==pointer?{occurrencePointer:safeFinding('',pointer).pointer}:{}),
            ...(code==='parameter.path.required' && authored && !authored.shared && doc?.syntaxSafe(pointer)?{fixes:['path-parameter-required']}:{}) });
    };
    for(const problem of problems){
        if(problem.partial)complete=false;
        diagnostic(problem.resource,problem.category,problem.code,problem.message,'',problem.range,problem.severity);
    }
    const parsedAt = performance.now();
    const syntaxComplete=!findings.some(f=>f.code.startsWith('limit.'));
    const categoryStates=()=>({syntax:{complete:syntaxComplete,producer:'busyapi',producerVersion:engineVersion,snapshot:input.snapshot,coverage:'strict-json-and-yaml12-core'},
        security:{complete:false,status:'not-run',producer:'busyapi-security-design',producerVersion:'1',snapshot:input.snapshot},
        policy:{complete:false,status:'not-run',required:false},runtime:{complete:false,status:'not-implemented',required:false}});
    const root = docs.get(input.root);
    const rootResource = input.resources.find((r: Resource) => r.id === input.root);
    if (!root || !rootResource)
        return { version: 1, snapshot: input.snapshot, status: findings.some(d => d.code.startsWith('limit.')) ? 'incomplete' : 'invalid', complete: false, findings, operations, components, references, versions, categories:categoryStates(), coverage: { syntax: 'strict-json-and-yaml12-core', openapi: 'not-run' } };
    const data = root.root.value;
    const declaration = specificationDeclaration(data);
    const specification = declaration.status === 'supported' ? declaration.specification : undefined;
    const family = specification?.family ?? '';
    if (declaration.status !== 'supported') {
        supported = false;
        complete = false;
        diagnostic(rootResource, 'openapi', declaration.code, declaration.message, declaration.pointer);
    }
    if (modernFamily(family) && specification.schemaDialect!==null && !supportedSchemaDialect({family,dialect:specification.schemaDialect})) {
        complete = false;
        diagnostic(rootResource, 'openapi', 'dialect.unsupported', 'The root JSON Schema dialect is not supported', '/jsonSchemaDialect', undefined, 'warning');
    }
    const graph = context?.graph??sourceGraph(input,docs,family);
    if (supported) {
        const validate = ajv.getSchema(structuralSchema(family).$id);
        if (!validate(family==='2.0'?swaggerNativeMetaView(root,graph):data))
            for (const e of validate.errors.slice(0, 200))
                diagnostic(rootResource, 'openapi', 'structure.' + e.keyword, e.message ?? 'Structural violation', e.instancePath);
    }
    const validatedAt = performance.now();

    const index = (document: SourceDocument, pointer: string, value: any, extra: any = {}) => ({ syntaxSafe: document.syntaxSafe(pointer), nodeKind: document.nodes.get(pointer)?.kind, root: input.root, resource: document.id, markdownBase:referenceMarkdownContext(graph,document.id,pointer), generation: input.resources.find((r: Resource) => r.id === document.id)?.generation, pointer, range: document.nodes.get(pointer)?.range ?? [...document.nodes.entries()].filter(([p]) => pointer.startsWith(p+'/')).sort((a,b)=>b[0].length-a[0].length)[0]?.[1].range ?? [0,0], value, ...extra, shared: (document.nodes.get(pointer)?.shared ?? false) || extra.shared === true || !document.nodes.has(pointer) });
    for(const occurrence of graph.operations()) {
        const {source,pathItem}=occurrence,document=docs.get(source.resource)!,view=graph.pathItem(pathItem);
        if(!view.complete)complete=false;
        const inherited=(name:string)=>{const field=view.fields.get(name);return field?docs.get(field.resource)!.dataNode(field.pointer)!.value:undefined;};
        operations.push(index(document,source.pointer,document.dataNode(source.pointer)?.value,{
            kind:'operation',...yamlOwnershipProjection(document,source.pointer,'operation'),
            fields:authoringFields(graph,graph.scopeAs(source.resource,source.pointer,'operation')!,document.dataNode(source.pointer)),markdownBase:referenceMarkdownContext(graph,source.resource,source.pointer,graph.scopeAs(source.resource,source.pointer,'operation')),
            path:occurrence.path,method:occurrence.method,customMethod:occurrence.customMethod===true,role:occurrence.role,shared:occurrence.shared,
            occurrence:occurrence.occurrence,family:graph.scope(source.resource,source.pointer).family,
            inheritedParameters:view.fields.has('parameters')?inherited('parameters'):[],
            pathContext:{...pathItem,complete:view.complete,fields:Object.fromEntries(view.fields),
                reference:docs.get(pathItem.resource)!.dataNode(pathItem.pointer)?.value?.$ref,
                summary:inherited('summary'),description:inherited('description'),servers:inherited('servers')},
        }));
    }
    const componentLocations=Object.fromEntries(['schema','parameter','response','header','request-body','example','link','callback','path-item','security','media'].flatMap(kind=>{
        const group=componentFamily(kind,family);return group?[[group,componentLocation(group,family)]]:[];
    }));
    const componentValues=family==='2.0'?Object.fromEntries(Object.entries(componentLocations).map(([group,pointer])=>[group,root.dataNode(String(pointer))?.value??{}])):data?.components??{};
    for (const [group, objects] of Object.entries(componentValues) as any)
        for (const [name, v] of Object.entries(objects ?? {}) as any)
            components.push(index(root, (componentLocations[group]??'/components/'+escape(group)) + '/' + escape(name), v, { group, name }));
    const schemaScopes=graph.scopesFor('schema').filter(scope=>graph.isEntryUse(scope)),physicalRoots=schemaRoots(schemaScopes.filter(scope=>!scope.sourceKind)),metaRoots=[...physicalRoots,...schemaScopes.filter(scope=>scope.sourceKind)],nestedBoundaries=nestedSchemaBoundaries(physicalRoots,graph);
    const exactNumericKeywords=new Set(['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minLength','maxLength','minItems','maxItems','minProperties','maxProperties','minContains','maxContains']);
    const exactNumericDeferred=(doc:SourceDocument,pointer:string)=>{
        const value=doc.nodes.get(pointer)?.value;
        return typeof value==='number'&&exactNumericKeywords.has(segments(pointer).at(-1)!)&&
            (!Number.isFinite(value)||value===0&&!/^-?0(?:\.0+)?(?:[eE][+-]?\d+)?$/.test(doc.dataJson(pointer)));
    };
    for (const scope of metaRoots) {
        if (!supportedSchemaDialect(scope)) continue;
        const doc = docs.get(scope.resource)!;
        const value = schemaMetaView(doc.dataNode(scope.pointer)!.value,scope.pointer,nestedBoundaries(scope));
        if(!modernFamily(scope.family)){
            if(!scope.sourceKind)continue;
            const role=graph.referenceObject(value,scope)?'reference':'schema';
            const validator=ajv.getSchema(structuralSchema(scope.family).$id+'#/$defs/'+role);
            if(validator&&!validator(scope.family==='2.0'?swaggerNativeMetaView(doc,graph,scope.pointer,value):value))for(const error of (validator.errors??[]).slice(0,32)){
                if(exactNumericDeferred(doc,scope.pointer+error.instancePath))continue;
                diagnostic(input.resources.find((resource:Resource)=>resource.id===doc.id),'openapi','schema.'+error.keyword,
                    error.message??'Invalid restricted Schema Object',scope.pointer+error.instancePath);
            }
            continue;
        }
        if (typeof value !== 'boolean' && (value === null || typeof value !== 'object' || Array.isArray(value))) {
            diagnostic(input.resources.find((r: Resource) => r.id === doc.id), 'openapi', 'schema.type', 'A Schema Object must be an object or a boolean', scope.pointer);
            continue;
        }
        const metaValue = value && typeof value === 'object' ? { ...value } : value;
        if (metaValue && typeof metaValue === 'object') delete metaValue.$schema;
        if (!ajv.validateSchema(metaValue))
            for (const e of (ajv.errors ?? []).slice(0, 32)) {
                const pointer=scope.pointer+e.instancePath;
                // This fast stage is a JS structural projection. Numeric
                // keyword values are decided by the awaited exact-CST stage,
                // not rounded zero/infinity/integers in this projection.
                if(exactNumericDeferred(doc,pointer))continue;
                diagnostic(input.resources.find((r: Resource) => r.id === doc.id), 'openapi', 'schema.' + e.keyword, e.message ?? 'Invalid JSON Schema keyword', scope.pointer + e.instancePath);
            }
    }
    const targetKinds: Record<string, string> = { operation: 'operation', parameter: 'parameter', response: 'response', header: 'header', example: 'example', link: 'link', 'request-body': 'request-body', security: 'security-scheme', 'path-item': 'path-item', media: 'media-type', callback: 'callback' };
    for (const ref of graph.entryReferences()) {
        const doc = docs.get(ref.resource)!;
        references.push(index(doc, ref.pointer + '/' + escape(ref.keyword), ref.value, {
            kind: ref.kind === 'schema' ? 'schema' : 'reference', contextKind: ref.kind,
            keyword: ref.keyword, base: ref.base, dialect: ref.dialect, connection: ref.connection,
            ...(ref.connection === 'security' ? {range: doc.nodes.get(ref.pointer + '/' + escape(ref.keyword))?.keyRange ?? doc.nodes.get(ref.pointer + '/' + escape(ref.keyword))?.range} : {}),
            resolution: ref.resolution, targetUri: ref.targetUri,
            candidateResources: ref.candidateResources,
            candidateTargets: ref.candidateTargets,
            targetResource: ref.targetResource, targetPointer: ref.targetPointer,
            targetRange: ref.resolution === 'resolved' ? docs.get(ref.targetResource!)?.dataNode(ref.targetPointer!)?.range : undefined,
            dynamic: ref.dynamic,
        }));
        if (ref.resolution !== 'resolved' || ref.kind === 'schema') continue;
        const targetFamily = graph.scopeAs(ref.targetResource!, ref.targetPointer!,ref.kind)?.family;
        const context = targetKinds[ref.kind];
        const standard = context && structuralSchema(targetFamily);
        const validator = standard && ajv.getSchema(standard.$id + '#/$defs/' + context);
        const target = docs.get(ref.targetResource!)!;
        const targetValue = target.dataNode(ref.targetPointer!)!.value;
        if (validator && !(targetValue && typeof targetValue.$ref === 'string') && !validator(targetFamily==='2.0'?swaggerNativeMetaView(target,graph,ref.targetPointer!,targetValue):targetValue))
            for (const e of (validator.errors ?? []).slice(0, 32))
                diagnostic(input.resources.find((r: Resource) => r.id === target.id), 'openapi', 'reference.target.' + e.keyword, e.message ?? 'Invalid referenced object', ref.targetPointer + e.instancePath);
    }
    for (const operation of operations) {
        const document = docs.get(operation.resource)!;
        operation.details = {};
        const detail = (node: any) => {
            if (node.kind === 'object' || node.pointer.endsWith('/schema') || /\/properties\/[^/]+$/.test(node.pointer) || node.pointer.endsWith('/example')) {
                const located = index(document, node.pointer, undefined, { occurrence: operation.occurrence });
                delete located.value;
                operation.details[node.pointer] = located;
            }
            for (const child of node.children.values())
                detail(child);
        };
        for (const child of document.nodes.get(operation.pointer)?.children.values() ?? [])
            detail(child);
        const owner = docs.get(operation.resource)!;
        operation.exampleTexts = {};
        for (const [status, response] of Object.entries(operation.value?.responses ?? {}) as any) {
            for (const [media, content] of Object.entries(response?.content ?? {}) as any) {
                const pointer = operation.pointer + '/responses/' + escape(status) + '/content/' + escape(media) + '/example';
                if (content && Object.hasOwn(content, 'example') && owner.nodes.has(pointer)) {
                    (operation.exampleTexts[status] ??= {})[media] = owner.dataJson(pointer);
                }
            }
        }
    }
    if (supported)
        for (const op of operations)
            if (op.value && typeof op.value === 'object' && !Array.isArray(op.value) && (op.value.responses && typeof op.value.responses === 'object' && !Object.keys(op.value.responses).some(k => !k.startsWith('x-'))))
                diagnostic(input.resources.find((r: Resource) => r.id === op.resource), 'openapi', 'operation.responses.empty', 'A Responses Object must contain at least one response', op.pointer);
    for (const issue of new ParameterSemantics(graph).checks(operations)) {
        if(issue.incomplete)complete=false;
        diagnostic(input.resources.find((r:Resource)=>r.id===issue.resource),'openapi',issue.code,issue.message,issue.pointer,issue.range,issue.severity??'error');
    }
    for (const issue of [...authoringRelationships(graph), ...serverRelationships(graph),...swaggerServerRelationships(graph), ...xmlRelationships(graph), ...documentUriRelationships(graph), ...restrictedSchemaIssues(graph), ...securityRequirementIssues(graph), ...mediaTypeIssues(graph), ...formMediaIssues(graph),...responseStatusIssues(graph)]) {
        if(issue.incomplete)complete=false;
        diagnostic(input.resources.find((r:Resource)=>r.id===issue.resource),'openapi',issue.code,issue.message,issue.pointer,undefined,issue.severity??'error',issue.incomplete);
    }
    const security=securityDesign(input,docs,graph,operations);
    findings.push(...security.findings);
    if(!security.complete)complete=false;
    // Emit this capture's completed graph findings once. Read-only view queries
    // do not extend its diagnostic state.
    for (const issue of graph.issues) {
        if (issue.incomplete) complete = false;
        diagnostic(input.resources.find((r: Resource) => r.id === issue.resource), 'openapi', issue.code, issue.message, issue.pointer, undefined, issue.severity??(issue.code === 'dialect.unsupported' ? 'warning' : 'error'));
    }
    const categories={...categoryStates(),security:Object.fromEntries(Object.entries(security).filter(([name])=>name!=='findings'))};
    return { ...(input.measure ? { timings: { parseMs: parsedAt - started, structuralMs: validatedAt - parsedAt, projectionMs: performance.now() - validatedAt } } : {}), version: 1, snapshot: input.snapshot, authoring:authoringRestrictions(findings), status: findings.some(d => d.category === 'syntax') ? 'invalid' : !supported ? 'unsupported' : !complete ? 'incomplete' : findings.some(d => d.severity === 'error') ? 'invalid' : 'complete', complete: complete && supported, findings, categories, info: index(root, '/info', data?.info ?? {}, {kind:'info',...yamlOwnershipProjection(root,'/info','info'),fields: authoringFields(graph,graph.scopeAs(root.id,'/info','info')??{...graph.scope(root.id,''),pointer:'/info',kind:'info'},root.dataNode('/info'))}), specification, openapi: specification?.declaredVersion, pathItems: ['paths','webhooks'].flatMap(role => data?.[role] && typeof data[role]==='object' && !Array.isArray(data[role]) ? Object.keys(data[role]).filter(name=>role==='webhooks'||name.startsWith('/')).map(name=>index(root,'/'+role+'/'+escape(name),undefined,{name,role})) : []), operations, components, componentLocations, references, externalExamples:externalExampleRequests(graph), coverage: { syntax: 'strict-json-and-yaml12-core', openapi: 'official-structural-shapes-and-initial-authoring-semantics', schemas: '2020-12-keyword-shapes', references: 'uri-resource-identities-pointers-anchors-and-contextual-dynamic-navigation', formats: 'not-validated', security:security.coverage }, versions, resources: input.resources.map((r: Resource) => ({ id: r.id, generation: r.generation, identity: r.identity })), otherRootObjects: Object.keys(data ?? {}).filter(k => !['openapi', 'info', 'paths', 'components'].includes(k)).map(name => index(root, '/' + escape(name), undefined, { name })) };
}
export function inspect(input: any) {
    const {docs, graph} = createGraph(input,'ordinary');
    const doc = docs.get(input.resource), node = doc?.dataNode(input.pointer);
    const pointer: string = input.pointer;
    const scope = graph.selectedScope(input.resource,input.pointer,input.contextKind);
    const family = scope?.family??(doc ? graph.scope(doc.id,input.pointer).family : graph.family);
    if (!isNativeFamily(family))
        throw new SourceError('version.unsupported', 'Native authoring requires a supported containing OpenAPI feature family');
    if (doc && !node) {
      {
        // Fixed nested collections may be absent with their parent (for
        // example components/schemas). Viewing this virtual location is read
        // only; its explicit creation targets the nearest existing owner and
        // the normal proposal writer creates only these legal ancestors.
        const tokens=segments(input.pointer);
        let at='',kind=graph.scopes.get(doc.id+'#')?.kind??'root',owner=doc.root;
        let missing=false,field:any;
        for(let i=0;i<tokens.length;i++) {
            const next=at+'/'+escape(tokens[i]),existing=doc.nodes.get(next);
            field=fieldsForScope(graph,{...graph.scope(doc.id,at),pointer:at,kind},doc.nodes.get(at)?.value??{}).find(f=>f.name===tokens[i]);
            const childKind=children({[tokens[i]]:{}},kind,family,doc.nodes.get(at)?.value??{})[0]?.[2];
            if(!field||!childKind||!['object','array','schema'].includes(field.type)) {field=undefined;break;}
            if(!missing&&existing)owner=existing;
            else missing=true;
            kind=childKind;at=next;
        }
        if(missing&&field&&owner.pointer!==input.pointer) {
            const generation=input.resources.find((r:Resource)=>r.id===doc.id).generation;
            return {version:1,snapshot:input.snapshot,root:input.root,resource:doc.id,generation,pointer:input.pointer,kind,absent:true,
                parent:{root:input.root,resource:doc.id,generation,pointer:owner.pointer,range:owner.range,nodeKind:owner.kind,syntaxSafe:doc.syntaxSafe(owner.pointer),shared:owner.shared},
                field:{...field,destinationPointer:input.pointer},fields:[],entries:[],references:[],count:0};
        }
      }
        const parts = segments(input.pointer), name = parts.pop()!, parentPointer = parts.length ? '/' + parts.map(escape).join('/') : '';
        const parent = doc.nodes.get(parentPointer), parentScope = graph.scopes.get(doc.id + '#' + parentPointer);
        const field = parent && parentScope && fieldsForScope(graph,parentScope,parent.value).find(f => f.name === name);
        const kind = parentScope && children({[name]: {}}, parentScope.kind, family, parent?.value)[0]?.[2];
        if (parent && field && kind && ['object', 'array', 'schema'].includes(field.type)) {
            const generation = input.resources.find((r: Resource) => r.id === doc.id).generation;
            return {version: 1, snapshot: input.snapshot, root: input.root, resource: doc.id, generation, pointer: input.pointer, kind, absent: true,
                parent: {root: input.root, resource: doc.id, generation, pointer: parentPointer, range: parent.range, nodeKind: parent.kind, syntaxSafe: doc.syntaxSafe(parentPointer), shared: parent.shared},
                field, fields: [], entries: [], references: [], count: 0};
        }
    }
    if (!doc || !node || !scope) throw new SourceError('inspect.context', 'This occurrence has no established specification context');
    const resource = input.resources.find((r: Resource) => r.id === doc.id);
    const tokens = segments(pointer), last = tokens.pop();
    const parentPointer = tokens.length ? '/' + tokens.map(escape).join('/') : '';
    const parentNode = pointer ? doc.nodes.get(parentPointer) : undefined;
    const parentScope = parentNode && graph.scopes.get(doc.id + '#' + parentPointer);
    const fragmentDefinition = parentNode?.kind === 'object' && (!parentScope || parentScope.kind === 'root' && !graph.specifications.has(doc.id));
    const removable = !!parentNode && (fragmentDefinition || !!parentScope && removableField(parentScope.kind, family, parentNode.value, last!, tokens.at(-1),graph.allowsReference(parentScope)));
    // Semantic alias occurrences keep their logical identity and physical
    // provenance. Reading them never creates editable virtual syntax nodes.
    const located = (n: Node, kind: string, occurrence: string) => {
        const provenance = doc.dataLocation(occurrence);
        const authored = doc.nodes.get(occurrence);
        return {
            root: input.root, resource: doc.id, generation: resource.generation,
            pointer: occurrence, ...provenance,
            range: authored?.range ?? provenance.range,
            syntaxSafe: doc.syntaxSafe(occurrence),
            nodeKind: kind === 'schema' && typeof n.value === 'boolean' ? 'boolean' : (authored ?? n).kind,
            shared: (authored ?? n).shared || n.pointer !== occurrence, kind,
        };
    };
    const definitions = authoringFields(graph,scope,node);
    const childKindAt=(name:string,value:any)=>graph.referenceObject(node.value,scope)?undefined:
        children({[name]:value},scope.kind,family,node.value)[0]?.[2]??
        (scope.kind==='root'&&!graph.specifications.has(doc.id)?graph.scopes.get(doc.id+'#'+pointer+'/'+escape(name))?.kind:undefined);
    const fields = definitions.map(field => {
        const child = node.children.get(field.name);
        const childKind = childKindAt(field.name,child?.value??{});
        return {...field, childKind, present: !!child, ...(child ? {dataType: child.value===null?'null':Array.isArray(child.value)?'array':typeof child.value, target: located(child, childKind??'data', pointer+'/'+escape(field.name)),
            ...(typeof child.value !== 'object' && String(child.value).length <= 16384 ? {value: child.value} : {}),
            ...(child.range[1] - child.range[0] <= 16384 ? {raw: doc.dataJson(pointer+'/'+escape(field.name))} : {}), count: child.children.size} : {})};
    });
    const offset = Math.min(Math.max(0, Number.isInteger(input.offset) ? input.offset : 0), Math.max(0, (Math.ceil(node.children.size / 50) - 1) * 50));
    const ownerPointer = scope.kind === 'schema-map' && pointer.endsWith('/properties') ? pointer.slice(0, -'/properties'.length) : undefined;
    const ownerSchema = ownerPointer === undefined ? undefined : doc.dataNode(ownerPointer);
    const securityBinding=(pointer:string,name:string)=>{
        const reference=graph.references.find(ref=>ref.resource===doc.id&&ref.pointer===pointer&&ref.keyword===name&&ref.connection==='security');
        return reference?{name:reference.value,kind:securityRequirementValueRule(graph,reference)}:undefined;
    };
    const binding=parentScope?.kind==='security-requirement'&&scope.kind==='string-array'?securityBinding(parentPointer,last!):undefined;
    const entries = [...node.children].slice(offset, offset + 50).map(([name, child]) => ({name,
        ...located(child, childKindAt(name,child.value)??'data', pointer+'/'+escape(name)),
        ...(typeof child.value !== 'object' && String(child.value).length <= 240 ? {value: child.value} : {}),
        ...(child.range[1] - child.range[0] <= 16384 ? {raw: doc.dataJson(pointer+'/'+escape(name))} : {}),
        ...(ownerSchema ? {required: Array.isArray(ownerSchema.value.required) && ownerSchema.value.required.includes(name)} : {}),
        ...(scope.kind==='security-requirement'?{securityBinding:securityBinding(pointer,name)}:{}), count: child.children.size}));
    const references = graph.referencesAt(doc.id,pointer,scope.kind).map(ref => ({...ref,
        ...(ref.resolution === 'resolved' ? {target: {root: input.root, resource: ref.targetResource, pointer: ref.targetPointer, kind:ref.kind,
            generation: input.resources.find((r: Resource) => r.id === ref.targetResource)?.generation, ...docs.get(ref.targetResource!)!.dataLocation(ref.targetPointer!)}} : {})}));
    let schemaTreeRoot:string|undefined;
    if(['schema','schema-map','schema-array'].includes(scope.kind)) {
      let at=pointer;
      while(true) {
        const primary=graph.scopes.get(doc.id+'#'+at);
        const parent=at===pointer?scope:primary&&['schema','schema-map','schema-array'].includes(primary.kind)?primary:graph.scopeAs(doc.id,at,'schema');
        if(parent?.kind==='schema')schemaTreeRoot=at;
        else if(!parent||!['schema-map','schema-array'].includes(parent.kind))break;
        if(!at)break;at=at.slice(0,at.lastIndexOf('/'));
      }
    }
    const componentDestinations=componentFamily(scope.kind,family)?[...docs.values()].filter(candidate=>graph.specifications.get(candidate.id)?.family===family&&candidate.syntaxSafe('')&&!candidate.root.shared).map(candidate=>candidate.id):[];
    const memberPolicy=collectionMemberNamePolicy(graph,scope),componentPolicy=componentFamily(scope.kind,family)?componentNamePolicy(family):undefined;
    const componentDefinition=!!componentPolicy&&graph.specifications.has(doc.id)&&reusableDefinitionPointer(pointer,family);
    const schemaDefinitionPolicy=schemaDefinitionNamePolicy(graph,scope);
    let operationContext:any;
    if(scope.kind==='operation'){
        let at=pointer;
        while(at){
            at=at.slice(0,at.lastIndexOf('/'));
            const path=graph.scopes.get(doc.id+'#'+at);
            if(path?.kind!=='path-item')continue;
            const collection=graph.scopes.get(doc.id+'#'+at.slice(0,at.lastIndexOf('/')));
            operationContext={pathItemPointer:at,method:segments(pointer).at(-1),additional:parentScope?.kind==='operation-map',
                canRelocatePath:collection?.kind==='path-map'&&graph.specifications.has(doc.id),path:segments(at).at(-1)};
            break;
        }
    }
    const sharedTarget=!!componentFamily(scope.kind,family)&&graph.references.some(ref=>ref.resolution==='resolved'&&ref.targetResource===doc.id&&ref.targetPointer===pointer);
    const referenceExtraction=!componentDefinition&&graph.scopes.get(doc.id+'#'+pointer)?.kind===scope.kind&&!!componentFamily(scope.kind,family)&&references.some(ref=>ref.keyword==='$ref'&&ref.resolution==='resolved');
    return {version: 1, snapshot: input.snapshot, family, ...(isNativeFamily(family)?{capabilities:capabilitiesFor(family)}:{}), customSchemaKeywords: modernFamily(family), ...located(node, scope.kind, pointer), interpretations:graph.scopesAt(doc.id,pointer).map(({kind,family,dialect})=>({kind,family,dialect})), sharedTarget, componentDestination: graph.specifications.get(doc.id)?.family===family, componentDestinations, ...(componentFamily(scope.kind,family)?{componentFamily:componentFamily(scope.kind,family)}:{}), ...(schemaTreeRoot!==undefined?{schemaTreeRoot}:{}), removable, allowsExtensions: allowsExtensions(scope.kind, family, node.value, segments(pointer).at(-1),graph.allowsReference(scope)), fields, entries, offset, count: node.children.size, references,
        ...yamlOwnershipProjection(doc,pointer,scope.kind),
        referenceExtraction,
        ...(scope.kind === 'schema' ? {schemaValueForms: schemaOccurrenceForms(graph, scope),
            schemaReferenceSiblings: hasSchemaReferenceSiblings(node.value, scope.kind, family)} : {}),
        ...(schemaEntryForms(graph, scope) ? {schemaEntryValueForms: schemaEntryForms(graph, scope)} : {}),
        ...(ownerSchema ? {ownerSchema: located(ownerSchema, 'schema', ownerPointer!)} : {}),
        schemaSuggestion:schemaInferenceSources(graph,scope),
        ...(binding?{securityBinding:binding}:{}),
        ...(memberPolicy?{memberNamePolicy:memberPolicy}:{}),
        ...(componentPolicy?{componentNamePolicy:componentPolicy}:{}),
        componentDefinition,
        ...(schemaDefinitionPolicy?{schemaDefinitionNamePolicy:schemaDefinitionPolicy}:{}),
        ...(scope.kind==='response'&&parentScope?.kind==='response-map'?{responseStatusNamePolicy:responseStatusNamePolicy(family)}:{}),
        value: Object.fromEntries(fields.filter(f => f.present && Object.hasOwn(f, 'value')).map(f => [f.name, f.value])),
        boolean: scope.kind==='schema'&&typeof node.value === 'boolean' ? node.value : undefined,
        ...(operationContext?{operationContext}:{}),
        ...(['operation','path-item'].includes(scope.kind)?{operationMethods:standardOperationMethods(scope.family)}:{})};
}

/** Explicit, captured data read for a form, not a projection on every reparse.
 * Payload keys remain opaque; exact numeric values come from the same CST. */
export function readDataValue(input:any) {
    const target=input.target,resource=(input.resources as Resource[]).find(r=>r.id===target?.resource);
    if(!resource||resource.generation!==target.generation||!['json','text'].includes(input.representation))
        throw new SourceError('data.value.stale','The captured data occurrence changed');
    const doc=parseResource(resource),node=doc.node(target.pointer);
    if(!doc.syntaxSafe(target.pointer)||JSON.stringify(target.range)!==JSON.stringify(node.range))
        throw new SourceError('data.value.stale','The captured data range changed or has ambiguous syntax');
    if(node.shared)throw new SourceError('edit.shared','Choose the explicit YAML source definition before editing shared data');
    if(input.representation==='text'&&typeof node.value!=='string')
        throw new SourceError('data.value.type','The selected value is not authored text');
    const value=input.representation==='text'?node.value:doc.dataJson(node.pointer);
    if(Buffer.byteLength(value)>16*1024*1024)
        throw new SourceError('limit.data.value','The captured data representation exceeds the 16 MiB editing budget');
    return {version:1,snapshot:input.snapshot,root:input.root,resource:resource.id,generation:resource.generation,
        pointer:node.pointer,range:node.range,representation:input.representation,value};
}

export function propose(input: any, source?: SourceDocument) {
    const resource: Resource = input.resources.find((r: Resource) => r.id === input.target.resource);
    if (!resource || resource.generation !== input.target.generation)
        throw new SourceError('edit.stale', 'Captured buffer generation is stale');
    let doc = source ?? parseResource(resource);
    doc.assertSafe(input.target.pointer);
    const captured = doc.node(input.target.pointer);
    if (input.target.range && JSON.stringify(captured.range) !== JSON.stringify(input.target.range))
        throw new SourceError('edit.stale', 'Source occurrence moved');
    if (input.target.expected !== undefined && resource.text.slice(...captured.range) !== input.target.expected)
        throw new SourceError('edit.stale', 'Captured source text changed');
    for (const action of input.actions) {
        if(Object.hasOwn(action,'schemaTypeChoices')){
            const pointer=typeof action.pointer==='string'?action.pointer:'';
            const parts=segments(pointer),name=parts.pop();
            const ownerPointer=parts.length?'/'+parts.map(escape).join('/'):'';
            const source={resource:resource.id,pointer:ownerPointer,range:doc.nodes.get(ownerPointer)?.range??captured.range};
            const graph=createGraph({...input,resources:input.resources.map((entry:Resource)=>entry.id===resource.id?{...entry,text:doc.text}:entry)}).graph;
            const scope=graph.scopeAs(resource.id,ownerPointer,'schema');
            if(name!=='type'||scope?.kind!=='schema'||!['set','remove'].includes(action.kind))
                throw new SourceError('edit.schema-type.stale','The captured schema type field is unavailable',source.range,undefined,source);
            const choices=schemaTypeChoices(graph,scope);
            if(!sameSchemaTypeChoices(action.schemaTypeChoices,choices))
                throw new SourceError('edit.schema-type.stale','The specification, schema dialect or shared type context changed',source.range,undefined,source);
            if(!choices.supported)
                throw new SourceError('edit.schema-type.unsupported','This schema dialect has no supported type editor',source.range,'unsupported',source);
            if((action.kind==='set'&&!Object.hasOwn(action,'value'))||!allowedSchemaType(action.kind==='remove'?undefined:action.value,choices))
                throw new SourceError('edit.schema-type.value','Choose a type or union permitted by this captured schema context',source.range,'specification',source);
        }
        let fieldForms: SchemaValueForms | undefined;
        if (Object.hasOwn(action, 'schemaValueForms')) {
            if (!['setData', 'createData', 'remove'].includes(action.kind) || typeof action.pointer !== 'string')
                throw new SourceError('edit.action', 'Schema field value forms require a captured data edit');
            const parts = segments(action.pointer), name = parts.pop();
            const parentPointer = parts.length ? '/' + parts.map(escape).join('/') : '';
            const {graph} = createGraph({...input, resources: input.resources.map((item: Resource) => item.id === doc.id ? {...item, text: doc.text} : item)});
            const wholeSchema = action.schemaValueForms?.field === '@schema';
            const schemaEntry = action.schemaValueForms?.field === '@entry';
            const ownerPointer = wholeSchema ? action.pointer : parentPointer;
            const source = {resource: doc.id, pointer: ownerPointer, range: doc.nodes.get(ownerPointer)?.range ?? captured.range};
            // Core's PropertySession captures physical ownership, not a view's
            // selected role. These descriptors explicitly name a schema or
            // schema collection; require that established graph role even
            // when another native interpretation is the physical primary.
            const scope = wholeSchema ? graph.scopeAs(doc.id,ownerPointer,'schema') : schemaEntry
                ? graph.scopeAs(doc.id,ownerPointer,doc.nodes.get(ownerPointer)?.kind === 'array' ? 'schema-array' : 'schema-map')
                : graph.selectedScope(doc.id,ownerPointer,ownerPointer===input.target.pointer?input.target.kind:undefined);
            fieldForms = scope && (wholeSchema ? schemaOccurrenceForms(graph, scope) :
                schemaEntry ? schemaEntryForms(graph, scope) :
                fieldsForScope(graph, scope, doc.node(parentPointer).value).find(field => field.name === name)?.schemaValueForms);
            if (!wholeSchema && !schemaEntry && (!fieldForms || !sameSchemaValueForms(action.schemaValueForms, fieldForms))) {
                fieldForms = graph.scopesAt(doc.id, ownerPointer).flatMap(role =>
                    fieldsForScope(graph, role, doc.node(ownerPointer).value).filter(field => field.name === name)
                        .map(field => field.schemaValueForms).filter((forms): forms is SchemaValueForms => !!forms))
                    .find(forms => sameSchemaValueForms(action.schemaValueForms, forms));
            }
            if (!fieldForms || !sameSchemaValueForms(action.schemaValueForms, fieldForms))
                throw new SourceError('edit.stale', 'The specification, schema dialect or captured field context changed; reopen the field before applying', source.range, undefined, source);
            if (!fieldForms.supported && action.kind !== 'remove')
                throw new SourceError('edit.schema.dialect.unsupported', 'Schema field value forms are unavailable for the declared schema dialect', source.range, 'unsupported', source);
        }
        if (action.kind === 'set' && segments(action.pointer).length === 3 && segments(action.pointer)[0] === 'paths') {
          const parts=segments(action.pointer), pathPointer='/paths/'+escape(parts[1]);
          const pathItem=doc.nodes.get(pathPointer);
          if (pathItem?.shared || pathItem?.value?.$ref) throw new SourceError('edit.path.reference','This Path Item has shared or referenced ownership; choose its source target explicitly');
          if (doc.nodes.has(action.pointer)) throw new SourceError('edit.collision','The operation destination is occupied');
        }

        if (action.pointer)
            doc.assertSafe(action.pointer);
        let text: string;
        if (action.kind === 'setRequired') {
            if (typeof action.name !== 'string' || typeof action.required !== 'boolean') throw new SourceError('edit.action', 'Required membership needs a property name and boolean choice');
            const schema = doc.node(action.pointer);
            if (schema.kind !== 'object' || doc.nodes.get(action.pointer + '/properties')?.kind !== 'object' || !Object.hasOwn(schema.value.properties, action.name)) throw new SourceError('schema.property.missing', 'The property is not authored in this schema');
            const list = schema.value.required;
            if (list !== undefined && (!Array.isArray(list) || list.some((value: any) => typeof value !== 'string') || new Set(list).size !== list.length)) throw new SourceError('schema.required.shape', 'Repair the authored required list before changing membership');
            const index = list?.indexOf(action.name) ?? -1;
            if (action.required === (index >= 0)) text = doc.text;
            else if (action.required) {
                if (list === undefined) text = doc.set(action.pointer + '/required', [action.name]);
                else text = doc.set(action.pointer + '/required/' + list.length, action.name);
            } else {
                const owner = createGraph(input).graph.scope(resource.id, action.pointer);
                text = doc.remove(action.pointer + '/required' + (!modernFamily(owner.family) && list.length === 1 ? '' : '/' + index));
            }
        }
        else if (action.kind === 'rename') {
            const n = doc.node(action.pointer);
            const parts = segments(action.pointer);
            parts.pop();
            const parent = doc.node(parts.length ? '/' + parts.map(escape).join('/') : '');
            if (segments(action.pointer).at(-1) === action.name) continue;
            if (parent.children.has(action.name))
                throw new SourceError('edit.collision', 'Destination key already exists');
            if (n.shared || n.keyShared || !n.keyRange)
                throw new SourceError('edit.shared', 'Key is shared or has no editable source occurrence');
            const rawKey = doc.text.slice(...n.keyRange);
            const keyText = doc.format === 'yaml' && rawKey.startsWith("'") ? "'" + String(action.name).replaceAll("'", "''") + "'" : rawKey.startsWith('"') ? JSON.stringify(action.name) : doc.emit(action.name, undefined, parent.flow);
            text = doc.replace(...n.keyRange, keyText);
        }
        else if (action.kind === 'setExample' || action.kind === 'setData' || action.kind === 'createData') {
            if (action.kind === 'createData' && doc.nodes.has(action.pointer)) throw new SourceError('edit.collision', 'The destination already exists');
            text = setDataSource(doc, action.pointer, action.raw);
        }
        else if (action.kind === 'remove')
            text = doc.remove(action.pointer);
        else if (action.kind === 'append') {
            const n = doc.node(action.pointer);
            text = doc.set(action.pointer + '/' + n.children.size, action.value);
        }
        else if (action.kind === 'set' || action.kind === 'create') {
            if (action.kind === 'create' && doc.nodes.has(action.pointer)) throw new SourceError('edit.collision', 'The destination already exists');
            let p = action.pointer;
            const parts = segments(p);
            for (let i = 1; i < parts.length; i++) {
                const ancestor = '/' + parts.slice(0, i).map(escape).join('/');
                if (!doc.nodes.has(ancestor)) {
                    doc = new SourceDocument(doc.set(ancestor, {}), resource.id, true);
                }
            }
            text = doc.set(p, action.value);
        }
        else throw new SourceError('edit.action', 'Unknown source action');
        doc = new SourceDocument(text, resource.id, true);
        if (fieldForms && action.kind !== 'remove' && !allowsSchemaValue(fieldForms, doc.node(action.pointer)))
            throw new SourceError('edit.schema.value', 'This value does not have a permitted form for the captured schema field', doc.node(action.pointer).range, 'specification', {resource: doc.id, pointer: action.pointer, range: doc.node(action.pointer).range});
    }
    const original = resource.text, changed = doc.text;
    if (original === changed)
        return { version: 1, snapshot: input.snapshot, edits: [], nextRange: captured.range };
    let start = 0;
    while (start < Math.min(original.length, changed.length) && original[start] === changed[start])
        start++;
    let a = original.length, b = changed.length;
    while (a > start && b > start && original[a - 1] === changed[b - 1]) {
        a--;
        b--;
    }
    // Avoid splitting a surrogate pair at a generated boundary.
    if (start > 0 && /[\uDC00-\uDFFF]/.test(original[start]))
        start--;
    if (a > start && a < original.length && /[\uDC00-\uDFFF]/.test(original[a])) {
        a++;
        b++;
    }
    return { version: 1, snapshot: input.snapshot, nextRange: doc.nodes.get(input.target.pointer)?.range, edits: [{ buffer: resource.id, generation: resource.generation, start, end: a, expected: original.slice(start, a), replacement: changed.slice(start, b) }] };
}
export function discover(input: any) {
    const roots: any[] = [];
    for (const r of input.resources) {
        try {
            const d = new SourceDocument(r.text, r.id),declaration=specificationDeclaration(d.root.value);
            if (declaration.status==='supported')
                roots.push({ id: r.id, openapi: declaration.specification.declaredVersion, specification:declaration.specification, title: d.root.value.info?.title ?? r.id });
        }
        catch { }
    }
    return { roots };
}
