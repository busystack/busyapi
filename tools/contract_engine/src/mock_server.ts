import {protocol} from './worker_response';
import {MockConnectTransport,tunnelPolicy,mockTunnelProducer,type TunnelPolicy} from './mock_connect';
import {mockStreamResponse} from './mock_stream_response';
import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
// The pinned component exports a CommonJS default; use that exact public component.
const { default: mock, createInvalidInputResponse }:typeof import('@stoplight/prism-http/dist/mocker') = require('@stoplight/prism-http/dist/mocker');
import {transformOas2Operation} from '@stoplight/http-spec/oas2/operation';
import {transformOas3Operation} from '@stoplight/http-spec/oas3/operation';
import {OPERATION_CONFIG} from '@stoplight/http-spec/oas';
import { createLogger } from '@stoplight/prism-core';
import { ContentExample, createInstance, ProblemJsonError, type IHttpOperationConfig } from '@stoplight/prism-http';
import { DiagnosticSeverity, type IMediaTypeContent, type IHttpOperation } from '@stoplight/types';
const {default:route}:typeof import('@stoplight/prism-http/dist/router')=require('@stoplight/prism-http/dist/router');
import { findNodeAtLocation, Node, parseTree } from 'jsonc-parser';
import pino from 'pino';
import {specificationDeclaration} from './specification';
import {mockCapture,MockNativeValidation,type MockCapture,type NativeMockCheck} from './mock_native_validation';
import {record} from './engine_worker_client';
import {segments,SourceError} from './document';
import type {MockOperationLocation} from './mock_operations';
import {mockOperationDocument} from './mock_operations';
import {MockMethodTransport} from './mock_method_transport';
import {exactProxyResponse} from './mock_exact_proxy';
import {MockGenerationAdapter,defaultSwaggerResponseMedia} from './mock_generation_adapter';
import {mediaTypes} from './media_types';
import {encodePlainText} from './text_encoding';
import {embeddedMimeTextBytes} from './embedded_mime_text';
import {sourceLocation} from './mock_projection';

const maximumInput = 64 * 1024 * 1024;
const maximumRequestBody = 10 * 1024 * 1024;
const maximumUpstreamBody = 64 * 1024 * 1024;

interface StartInput {
  protocol: number;
  runtimeIdentity: string;
  snapshot: string;
  capture: MockCapture;
  derived: Record<string,unknown>;
  port?: number;
  tunnels?: TunnelPolicy;
  errors?: boolean;
  upstream?: string;
}

interface ExactExample {
  path: string;
  method: string;
  status: string;
  mediaType: string;
  name?: string;
  raw: string;
  serialized: boolean;
}

function write(value: unknown): void {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

async function readInput(): Promise<StartInput> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of process.stdin) {
    const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += value.length;
    if (bytes > maximumInput) throw new Error('mock input exceeds 64 MiB');
    chunks.push(value);
  }
  const input:unknown = JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if (
    !record(input) ||
    input.protocol !== protocol || typeof input.runtimeIdentity!=='string' ||
    typeof input.snapshot !== 'string' ||
    !/^[0-9a-f]{64}$/.test(input.snapshot) ||
    !record(input.derived) ||
    input.errors!==undefined&&typeof input.errors!=='boolean' ||
    input.upstream!==undefined&&typeof input.upstream!=='string' ||
    (input.port !== undefined &&
      (typeof input.port!=='number'||!Number.isInteger(input.port) || input.port < 0 || input.port > 65535))
  ) {
    throw new Error('invalid immutable mock start input');
  }
  const capture=mockCapture(input.capture);
  if(capture.snapshot!==input.snapshot)throw new Error('mock capture and startup snapshot identities differ');
  if (typeof input.upstream==='string') {
    let upstream: URL;
    try { upstream = new URL(input.upstream); }
    catch { throw new Error('invalid validation proxy target'); }
    if (!['http:', 'https:'].includes(upstream.protocol) || !upstream.hostname ||
      upstream.username || upstream.password || upstream.search || upstream.hash)
      throw new Error('validation proxy target must be an HTTP(S) base URL without credentials, query or fragment');
  }
  return {protocol,runtimeIdentity:input.runtimeIdentity,snapshot:input.snapshot,capture,tunnels:tunnelPolicy(input.tunnels),derived:input.derived,
    ...(typeof input.port==='number'?{port:input.port}:{}),...(typeof input.errors==='boolean'?{errors:input.errors}:{}),...(typeof input.upstream==='string'?{upstream:input.upstream}:{})};
}

function children(node: Node | undefined): Node[] {
  return node?.children ?? [];
}

function propertyName(node: Node): string | undefined {
  return node.type === 'property' && node.children?.[0]?.value !== undefined
    ? String(node.children[0].value)
    : undefined;
}

function exactExamples(text: string, tree: Node,operations:readonly MockOperationLocation[]): ExactExample[] {
  const output: ExactExample[] = [];
  for (const {path,wireMethod:method,pointer}of operations) {
      const responses = findNodeAtLocation(findNodeAtLocation(tree,segments(pointer)), ['responses']);
      for (const responseProperty of children(responses)) {
        const status = propertyName(responseProperty), response = responseProperty.children?.[1];
        if (!status || !response) continue;
        if(findNodeAtLocation(tree,['swagger'])?.value==='2.0')for(const property of children(findNodeAtLocation(response,['examples']))) {
          const mediaType=propertyName(property),value=property.children?.[1];
          if(mediaType&&value)output.push({path,method,status,mediaType,raw:text.slice(value.offset,value.offset+value.length),serialized:false});
        }
        const content = findNodeAtLocation(response, ['content']);
        for (const mediaProperty of children(content)) {
          const mediaType = propertyName(mediaProperty), media = mediaProperty.children?.[1];
          if (!mediaType || !media) continue;
          const direct = findNodeAtLocation(media, ['example']);
          if (direct) output.push({ path, method, status, mediaType, raw: text.slice(direct.offset, direct.offset + direct.length), serialized: false });
          const examples = findNodeAtLocation(media, ['examples']);
          for (const exampleProperty of children(examples)) {
            const name = propertyName(exampleProperty), example = exampleProperty.children?.[1];
            if (!name || !example) continue;
            for (const field of ['value', 'dataValue', 'serializedValue']) {
              const value = findNodeAtLocation(example, [field]);
              if (!value) continue;
              output.push({ path, method, status, mediaType, name,
                raw: text.slice(value.offset, value.offset + value.length),
                serialized: field === 'serializedValue' });
              break;
            }
          }
        }
      }
  }
  return output;
}

interface CapturedBody { value: unknown; raw?: Buffer }

async function body(request: IncomingMessage): Promise<CapturedBody> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    length += bytes.length;
    if (length > maximumRequestBody) throw Object.assign(new Error('request body exceeds 10 MiB'), { status: 413 });
    chunks.push(bytes);
  }
  if (length === 0) return { value: undefined, raw: Buffer.alloc(0) };
  const bytes = Buffer.concat(chunks), raw = bytes.toString('utf8');
  return { value: raw, raw: bytes };
}

function forwardPreservingBytes(rawRequests: WeakMap<object, Buffer | undefined>,
  rawResponses: WeakMap<object, Buffer>,signals:WeakMap<object,AbortSignal>,
  rawRequestHeaders:WeakMap<object,readonly string[]>,rawSearches:WeakMap<object,string>,
  decodedResponses:WeakMap<object,Buffer>,proxyFailures:WeakMap<object,SourceError>,streamReplies:WeakMap<object,{reply:ServerResponse;path:string;method:string}>,native:MockNativeValidation) {
  return ({ data: request, validations }: any, baseUrl: string) => (logger: any) => async () => {
    try {
      if (validations.length) {
        const error = new Error('Request did not conform to the captured contract');
        Object.assign(error, { status: 422 });
        return { _tag: 'Left', left: error };
      }
      const target = new URL(baseUrl), basePath = target.pathname.replace(/\/$/u, '');
      target.pathname = `${basePath}${request.url.path.startsWith('/') ? '' : '/'}${request.url.path}`;
      const search=rawSearches.get(request);
      if(typeof search!=='string')throw new SourceError('mock.proxy.target','The proxy omitted its original captured query');
      target.search = search;
      const method = String(request.method), raw = rawRequests.get(request);
      if ((method === 'GET' || method === 'HEAD') && raw?.length) {
        const error = new Error('Validation proxy does not replay a GET/HEAD request body');
        Object.assign(error, { status: 422 });
        return { _tag: 'Left', left: error };
      }
      const headers = new Headers();
      const hop = new Set(['host', 'content-length', 'connection', 'proxy-connection',
        'keep-alive', 'transfer-encoding', 'upgrade', 'te', 'trailer']);
      for (const [name, value] of Object.entries(request.headers ?? {}))
        if (!hop.has(name.toLowerCase()) && name.toLowerCase() !== 'accept-encoding') headers.append(name, String(value));
      headers.set('accept-encoding', 'identity');
      const capturedHeaders=rawRequestHeaders.get(request);
      if(!capturedHeaders)throw new SourceError('mock.proxy.headers','The proxy omitted its captured request field lines');
      const forwarded:string[]=[];
      for(let index=0;index<capturedHeaders.length;index+=2){
        const name=capturedHeaders[index];
        if(!hop.has(name.toLowerCase())&&name.toLowerCase()!=='accept-encoding')forwarded.push(name,capturedHeaders[index+1]);
      }
      forwarded.push('accept-encoding','identity');
      // Fetch normalizes field lines before the contract owner can inspect
      // them. Use the existing bounded exact transport for every proxy method.
      const stream=streamReplies.get(request),signal=signals.get(request);
      const response=await exactProxyResponse(target,method,headers,raw?.length?raw:undefined,maximumUpstreamBody,signal,forwarded,stream&&signal?mockStreamResponse(native,stream.path,stream.method,stream.reply,signal):undefined);
      if(response.streamed)return {_tag:'Right',right:{statusCode:response.status,headers:{},body:undefined}};
      const bytes=response.decoded;
      const responseHeaders: Record<string, string | string[]> = Object.create(null);
      for(let index=0;index<response.rawHeaders.length;index+=2){
        const name=response.rawHeaders[index].toLowerCase();
        if(hop.has(name))continue;
        const previous=responseHeaders[name];
        responseHeaders[name]=[...(typeof previous==='string'?[previous]:previous??[]),response.rawHeaders[index+1]];
      }
      const media = String(response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      const applicable=method!=='HEAD'&&response.status>=200&&![204,205,304].includes(response.status);
      let value: unknown = applicable?bytes:undefined;
      if (applicable&&(media === 'application/json' || media.endsWith('+json'))) {
        try{value=JSON.parse(bytes.toString('utf8'));}
        catch(error){if(!(error instanceof SyntaxError))throw error;}
      }
      else if (applicable&&media.startsWith('text/')) value = bytes.toString('utf8');
      const output = { statusCode: response.status, headers: responseHeaders, body: value };
      rawResponses.set(output,response.wire);
      decodedResponses.set(output,bytes);
      logger.info(`Validated one explicit upstream response with ${bytes.length} retained bytes`);
      return { _tag: 'Right', right: output };
    } catch (error) {
      if(error instanceof SourceError)proxyFailures.set(request,error);
      return { _tag: 'Left', left: error instanceof Error ? error : new Error(String(error)) };
    }
  };
}

function preference(request: IncomingMessage, url: URL) {
  const prefer = String(request.headers.prefer ?? '');
  const named = (name: string): string | undefined => {
    const match = new RegExp(`(?:^|[,;]\\s*)${name}=([^,;]+)`, 'i').exec(prefer);
    return match?.[1]?.trim().replace(/^"|"$/g, '');
  };
  const codeText = named('code') ?? url.searchParams.get('__code') ?? undefined;
  const dynamicText = named('dynamic') ?? url.searchParams.get('__dynamic') ?? undefined;
  return {
    code: codeText && /^\d{3}$/.test(codeText) ? Number(codeText) : undefined,
    exampleKey: named('example') ?? url.searchParams.get('__example') ?? undefined,
    dynamic: dynamicText === 'true',
  };
}

function exactBody(examples: ExactExample[], method: string, path: string, status: string,
  content: IMediaTypeContent | undefined, projected: ContentExample | undefined): string | undefined {
  if (!content) return undefined;
  const essence = content.mediaType.split(';')[0].trim().toLowerCase();
  if (!(essence === 'application/json' || essence.endsWith('+json'))) return undefined;
  // path is Prism's selected operation template, never the incoming URL.
  // Keep the full selected declaration, including case-sensitive parameters.
  const candidates = examples.filter(example => example.method === method && example.path === path &&
    example.mediaType === content.mediaType && example.status === status);
  if (!projected || !('value' in projected) || projected.value === undefined) return undefined;
  if (!content.examples?.includes(projected)) throw new Error('Selected mock example does not belong to its media declaration');
  const direct = candidates.find(example => example.name === undefined);
  // http-spec prepends a direct or schema default before named examples. A
  // schema default has no captured Media Type example bytes; do not confuse it
  // with a named example that happens to be called "default".
  const isDefault = projected === content.examples?.[0] &&
    (direct !== undefined || content.schema?.examples?.[0] !== undefined);
  const selected = isDefault ? direct : candidates.find(example => example.name === projected.key);
  if (!selected) return undefined;
  return selected.serialized ? JSON.parse(selected.raw) as string : selected.raw;
}

function violation(value: { path?: string[]; severity: number; code?: string | number; nativeCode?:string; detailCode?:string; message: string; source?:unknown; nativeSource?:unknown }, prefix: string) {
  return { location: [prefix, ...(value.path ?? [])], severity: DiagnosticSeverity[value.severity],
    code: value.code === undefined ? undefined : String(value.code),...(value.nativeCode?{nativeCode:value.nativeCode}:{}),...(value.detailCode?{detailCode:value.detailCode}:{}), message: value.message,...(value.nativeSource!==undefined?{source:value.nativeSource}:value.source!==undefined?{source:value.source}:{}) };
}

function nativeDiagnostics(checked:NativeMockCheck,severity:'error'|'warning'='error',response=false) {
  return checked.findings.filter(finding=>finding.severity===severity).map(finding=>({severity:severity==='error'?DiagnosticSeverity.Error:DiagnosticSeverity.Warning,code:severity==='error'&&!response?(finding.subject==='request-security'?401:422):String(finding.code),nativeCode:String(finding.code),message:finding.code+': '+finding.message,
    ...(typeof finding.detailCode==='string'?{detailCode:finding.detailCode}:{}),
    path:[(response||finding.subject==='request-parameter'||finding.subject==='request-security')&&typeof finding.subject==='string'?finding.subject:'body',...((response&&finding.subject==='response-header'||finding.subject==='request-parameter'||finding.subject==='request-security')&&typeof finding.location==='string'?[finding.location]:[]),...segments(typeof finding.pointer==='string'?finding.pointer:'')],
    ...(Array.isArray(finding.tags)&&finding.tags.every(tag=>typeof tag==='string')?{tags:finding.tags}:{}),
    ...(record(finding.source)?{nativeSource:finding.source}:record(finding.schema)?{nativeSource:finding.schema}:{})}));
}

function violationHeader(values:ReturnType<typeof violation>[]):string {
  const ascii=(value:unknown)=>JSON.stringify(value).replace(/[\u007f-\uffff]/g,character=>'\\u'+character.charCodeAt(0).toString(16).padStart(4,'0'));
  const entries:string[]=[];let bytes=2;
  for(const value of values){const encoded=ascii(value);if(bytes+encoded.length+1>7500){entries.push(ascii({severity:'Warning',code:'report.header.limit',message:'Additional diagnostic entries were omitted from this bounded header.'}));break;}entries.push(encoded);bytes+=encoded.length+1;}
  return '['+entries.join(',')+']';
}

function send(reply: ServerResponse, status: number, payload: string | Buffer | undefined): void {
  reply.statusCode = status;
  reply.end(payload);
}

async function main(): Promise<void> {
  const input = await readInput();
  const native=new MockNativeValidation(input.capture);
  if(native.runtimeIdentity!==input.runtimeIdentity){await native.close();throw new SourceError('engine.assets.cohort','Mock startup belongs to a different contract helper cohort');}
  let listening=false;
  try {
    const documentText=await native.prepare(input.derived);
    const tree = parseTree(documentText);
    if (!tree) throw new Error('mock input is not strict derived JSON');
    const document:unknown = JSON.parse(documentText);
    if(!record(document))throw new SourceError('mock.capture','The captured root is not an object');
    const declaration=specificationDeclaration(document);
    if(declaration.status!=='supported')
      throw new Error('mock input must be a supported OpenAPI document');
    // This qualified in-memory path never asks Prism's path loader to reinterpret
    // a literal Example Object `$ref` property as a filesystem dependency.
    const projected=native.projectedOperations(document);
    const examples=exactExamples(documentText,tree,projected.operations);
    // The pinned collection enumerator ignores Path Item references and QUERY.
    // Its public per-operation API consumes the canonical captured inventory.
    const operations:IHttpOperation[]=projected.operations.map(location=>{
      const {path,method,wireMethod,defaultResponseMedia}=location;
      const options={document:mockOperationDocument(projected.document,location),name:path,method,config:OPERATION_CONFIG};
      const operation=declaration.specification.family==='2.0'?transformOas2Operation(options):transformOas3Operation(options);
      const located={...operation,path};
      const media=defaultResponseMedia?defaultSwaggerResponseMedia(projected.document,located):located;
      return {...media,method:wireMethod};
    });
    native.qualify(operations);
    if (operations.length === 0) throw new Error('mock input has no operations');
    const logger = createLogger('BusyAPIMock', { level: 'warn', base: undefined },
      pino.destination({ dest: 2, sync: false }));
    const rawRequests = new WeakMap<object, Buffer | undefined>();
    const rawResponses = new WeakMap<object, Buffer>();
    const decodedResponses = new WeakMap<object,Buffer>();
    const rawSearches=new WeakMap<object,string>();
    const rawRequestHeaders=new WeakMap<object,readonly string[]>();
    const proxyFailures=new WeakMap<object,SourceError>();
    const streamReplies=new WeakMap<object,{reply:ServerResponse;path:string;method:string}>();
    const generation=new MockGenerationAdapter(native);
    const signals=new WeakMap<object,AbortSignal>();
    const nativeChecks=new WeakMap<object,NativeMockCheck>();
    const nativeSecurityChecks=new WeakMap<object,NativeMockCheck>();
    const commonConfig = { checkSecurity: true, validateRequest: true, validateResponse: false,
      mock: { dynamic: false }, upstreamProxy: undefined, errors: input.errors !== false };
    const baseConfig = input.upstream
      ? { ...commonConfig, isProxy: true as const, upstream: new URL(input.upstream) }
      : { ...commonConfig, isProxy: false as const };
    const prism = createInstance(baseConfig, { logger,
      validateSecurity: options=>{
        const checked=nativeSecurityChecks.get(options.element);
        if(!checked||!checked.complete)throw new Error('Native security validation did not complete before Prism dispatch');
        const [first,...rest]=nativeDiagnostics(checked);
        if(!checked.valid&&!first)throw new Error('Native security validation omitted its findings');
        return checked.valid?{_tag:'Right',right:options.element}:{_tag:'Left',left:[first,...rest]};
      },
      validateInput: options=>{
        const checked=nativeChecks.get(options.element);
        if(!checked||!checked.complete)throw new Error('Native request validation did not complete before Prism input validation');
        const diagnostics=nativeDiagnostics(checked),[first,...rest]=diagnostics;
        if(!checked.valid&&!first)throw new Error('Native request validation omitted its invalid-input findings');
        // Prism owns routing and response negotiation. Input assertions and
        // security declarations use the original captured native graph.
        return checked.valid?{_tag:'Right',right:options.element}:{_tag:'Left',left:[first,...rest]};
      },
      mock: options => logger => {
        const result = mock(options)(logger);
        if(result._tag==='Right') {
          const output=result.right, resource=options.resource;
          const responses=resource.responses;
          const declaration=responses.find(response=>response.code===String(output.statusCode))
            ??responses.find(response=>response.code===`${Math.floor(output.statusCode/100)}XX`)
            ??responses.find(response=>response.code==='default');
          const mediaType=Object.entries(output.headers??{}).find(([name])=>name.toLowerCase()==='content-type')?.[1];
          const content=declaration?.contents?.find(content=>content.mediaType===mediaType);
          // Valid requests use the requested key or Prism's transformed-array
          // head, which can differ from CST order for integer example names.
          let projected=options.config.exampleKey
            ?content?.examples?.find(example=>example.key===options.config.exampleKey)
            :content?.examples?.[0];
          if(options.input.validations.some(value=>value.severity===DiagnosticSeverity.Error)) {
            // Invalid requests can suppress the preference. Reuse the pinned
            // negotiator's selected object rather than duplicate its status rules
            // or infer identity from parsed values (which can round identically).
            const [first,...rest]=options.input.validations;
            const selection=createInvalidInputResponse([first,...rest],responses,options.config)(logger.child({}, {level:'silent'}));
            if(selection._tag==='Left')throw new Error('Unable to recover the selected mock error example');
            projected=selection.right.bodyExample;
          }
          const wire=generation.wireBody(content,output.body);
          const exact=wire!==undefined?undefined:generation.rawBody(content)??
            (declaration&&(!options.config.dynamic||options.config.exampleKey!==undefined)
              ?exactBody(examples,resource.method,resource.path,declaration.code,content,projected):undefined);
          if(wire!==undefined){rawResponses.set(output,wire);const type=generation.wireMediaType(content);if(type){const name=Object.keys(output.headers??{}).find(name=>name.toLowerCase()==='content-type')??'content-type';(output.headers??={})[name]=type;}}
          else if(exact!==undefined) {
            // Preserve lexemes only for the example Prism actually returned.
            // Its validation still sees the same projected value as these bytes.
            if(!isDeepStrictEqual(JSON.parse(exact),output.body))throw new Error('Selected mock example does not match Prism output');
            rawResponses.set(output,Buffer.from(exact,'utf8'));
          }
        }
        return result;
      },
      ...(input.upstream ? { forward: forwardPreservingBytes(rawRequests, rawResponses,signals,rawRequestHeaders,rawSearches,decodedResponses,proxyFailures,streamReplies,native) as never } : {}) });
    const server = createServer(async (request, reply) => {
      reply.setHeader('busyapi-request-security-complete','false');
      reply.setHeader('busyapi-response-validation-complete','false');
      const cancellation=new AbortController();
      request.once('aborted',()=>cancellation.abort());
      reply.once('close',()=>{if(!reply.writableEnded)cancellation.abort();});
      try {
        request.method=methods.method(request);
        const url = new URL(request.url ?? '/', 'http://127.0.0.1');
        const preferences = preference(request, url);
        const query: Record<string, string | string[]> = Object.create(null);
        for (const name of url.searchParams.keys()) {
          const values = url.searchParams.getAll(name);
          query[name] = values.length === 1 ? values[0] : values;
        }
        const headers: Record<string, string> = Object.create(null);
        for (const [name, value] of Object.entries(request.headers))
          if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : value;
        // Node 24's cooked header map can omit valid names inherited from
        // Object.prototype. Retain those actual fields from rawHeaders while
        // keeping Node's existing duplicate/credential handling for other names.
        const rawFields=new Map<string,string[]>();
        for(let index=0;index<request.rawHeaders.length;index+=2){
          const name=request.rawHeaders[index].toLowerCase();
          if(!Object.hasOwn(headers,name))rawFields.set(name,[...(rawFields.get(name)??[]),request.rawHeaders[index+1]]);
        }
        for(const [name,values]of rawFields)headers[name]=values.join(', ');
        const captured = await body(request);
        const prismRequest = { method: request.method as never,
          url: { path: url.pathname, query }, headers, body: captured.value };
        rawRequests.set(prismRequest, captured.raw);
        rawRequestHeaders.set(prismRequest,[...request.rawHeaders]);
        rawSearches.set(prismRequest,url.search);
        signals.set(prismRequest,cancellation.signal);
        // The pinned router folds methods. Empty vendor-only methods exclude
        // other capitalizations while preserving its path/405 diagnostics.
        const routedOperations=operations.map(operation=>operation.method===request.method?operation:{...operation,method:''});
        const selected=route({resources:routedOperations,input:prismRequest});
        if(selected._tag==='Right'){
          const securityCheck=native.security(selected.right.path,selected.right.method,url.search.slice(1),request.rawHeaders,cancellation.signal);
          nativeSecurityChecks.set(prismRequest,securityCheck);
          reply.setHeader('busyapi-request-security-complete',String(securityCheck.complete));
          const bodyCheck=await native.body(selected.right.path,selected.right.method,captured.raw??Buffer.alloc(0),headers['content-type'],(captured.raw?.length??0)>0||headers['content-type']!==undefined,cancellation.signal);
          const parameterCheck=await native.parameters(selected.right.path,selected.right.method,url.pathname,url.search.slice(1),headers,cancellation.signal,request.rawHeaders);
          const check={complete:bodyCheck.complete&&parameterCheck.complete,valid:bodyCheck.valid&&parameterCheck.valid,findings:[...bodyCheck.findings,...parameterCheck.findings]};
          if(!check.complete||!securityCheck.complete){
            if(reply.destroyed)return;
            reply.setHeader('content-type','application/problem+json');
            send(reply,501,JSON.stringify({type:'urn:busyapi:native-validation-incomplete',title:'Native request validation did not complete',status:501,complete:false,findings:[...securityCheck.findings,...check.findings]}));
            return;
          }
          nativeChecks.set(prismRequest,check);
          // Callback expressions consume Prism's JSON object projection only
          // after native framing/evaluation. These machine numbers never feed
          // the canonical validator or replace the retained request bytes.
          const essence=headers['content-type']?.split(';')[0].trim().toLowerCase();
          const modeled=bodyCheck.evaluations?.find(value=>typeof value.modeledData==='string')?.modeledData;
          if(check.valid&&typeof modeled==='string')prismRequest.body=JSON.parse(modeled);
          if(captured.raw?.length&&(essence==='application/json'||essence?.endsWith('+json'))&&
              !check.findings.some(finding=>['runtime.body.syntax','runtime.request.content-type'].includes(String(finding.code))))
            prismRequest.body=JSON.parse(captured.raw.toString('utf8'));
        }
        if(selected._tag==='Right')streamReplies.set(prismRequest,{reply,path:selected.right.path,method:selected.right.method});
        let requestOperations=routedOperations;
        let requestMock:IHttpOperationConfig=preferences;
        if(!input.upstream&&selected._tag==='Right') {
          const checked=nativeChecks.get(prismRequest),security=nativeSecurityChecks.get(prismRequest);
          const diagnostics=[...(security?nativeDiagnostics(security):[]),...(checked?nativeDiagnostics(checked):[])];
          const prepared=await generation.prepare(selected.right,
            {...preferences,mediaTypes:headers.accept?.split(',')},diagnostics,
            logger.child({}, {level:'silent'}),cancellation.signal);
          if(cancellation.signal.aborted||reply.destroyed)return;
          requestOperations=routedOperations.map(value=>value===selected.right?prepared.operation:value);
          requestMock=prepared.configuration;
        }
        const outcome = await prism.request(prismRequest, requestOperations,
        { ...baseConfig, mock: requestMock })();
        if(cancellation.signal.aborted||reply.destroyed||reply.headersSent)return;
        if (outcome._tag === 'Left') {
          const error = outcome.left as Error & { status?: number; detail?: string;
            additional?: { headers?: Record<string, string> } };
          reply.setHeader('content-type', 'application/problem+json');
          for (const [name, value] of Object.entries(error.additional?.headers ?? {})) reply.setHeader(name, value);
          const checked=nativeChecks.get(prismRequest),security=nativeSecurityChecks.get(prismRequest);
          const findings=[...(security?[...nativeDiagnostics(security),...nativeDiagnostics(security,'warning')]:[]),...(checked?[...nativeDiagnostics(checked),...nativeDiagnostics(checked,'warning')]:[])];
          const failure=proxyFailures.get(prismRequest);
          const source=failure&&selected._tag==='Right'?native.operationSource(selected.right.path,selected.right.method):undefined;
          if(failure)findings.push({severity:failure.kind==='unsupported'?DiagnosticSeverity.Warning:DiagnosticSeverity.Error,
            code:failure.code,nativeCode:failure.code,message:failure.message,path:['response-body'],
            ...(source?{nativeSource:{...source,snapshot:input.snapshot}}:{})});
          if(findings.length)reply.setHeader('sl-violations',violationHeader(findings.map(value=>violation(value,'request'))));
          const status=failure?.kind==='unsupported'?501:error.status??500;
          send(reply,status,JSON.stringify({...ProblemJsonError.toProblemJson(error),status,complete:false,
            ...(failure?{findings:[{code:failure.code,kind:failure.kind??'operational',message:failure.message,source:source&&{...source,snapshot:input.snapshot}}]}:{})}));
          return;
        }
        const result = outcome.right;
        const checked=nativeChecks.get(prismRequest),notes=checked?nativeDiagnostics(checked,'warning').map(value=>violation(value,'request')):[];
        if(!input.upstream&&native&&selected._tag==='Right')result.output.headers=await native.responseHeaders(selected.right.path,selected.right.method,result.output.statusCode,result.output.headers??{},cancellation.signal) as Record<string,string>;
        for (const [name, value] of Object.entries(result.output.headers ?? {}))
          if(!['sl-violations','busyapi-response-validation-complete','busyapi-request-security-complete'].includes(name.toLowerCase()))reply.setHeader(name, value);
        const mediaType = String(reply.getHeader('content-type') ?? '').split(';')[0].trim().toLowerCase() || undefined;
        let payload = rawResponses.get(result.output) ?? (result.output.body === undefined ? undefined :
          mediaType && (mediaType === 'application/json' || mediaType.endsWith('+json'))
            ? JSON.stringify(result.output.body)
            : typeof result.output.body === 'string' ? result.output.body : JSON.stringify(result.output.body));
        let encodedText=false;
        if(!input.upstream&&typeof payload==='string'&&(mediaType==='text/plain'||mediaType?.startsWith('multipart/'))){
          try {
            const contentType=String(reply.getHeader('content-type'));
            if(mediaType==='text/plain'){
              const encoding=encodePlainText(payload,contentType,mediaTypes(contentType,false)[0].parameters.get('charset'));
              payload=encoding.bytes;
              const name=Object.keys(result.output.headers??{}).find(name=>name.toLowerCase()==='content-type')??'content-type';
              (result.output.headers??={})[name]=encoding.contentType;
              reply.setHeader(name,encoding.contentType);
            }else payload=embeddedMimeTextBytes(payload,contentType);
            encodedText=true;
          }catch(error){
            if(error instanceof SourceError&&selected._tag==='Right'){
              const source=native.operationSource(selected.right.path,selected.right.method);
              throw new SourceError(error.code,error.message,source.range,error.kind,source);
            }
            throw error;
          }
        }
        if((rawResponses.has(result.output)||encodedText)&&payload!==undefined)
          for(const name of Object.keys(result.output.headers??{}))if(name.toLowerCase()==='content-length') {
            const length=String(Buffer.byteLength(payload));
            result.output.headers![name]=length;reply.setHeader(name,length);
          }
        const responseCheck:NativeMockCheck=selected._tag==='Right'
          ?await native.response(selected.right.path,selected.right.method,result.output.statusCode,result.output.headers??{},decodedResponses.get(result.output)??(Buffer.isBuffer(payload)?payload:Buffer.from(payload??'','utf8')),cancellation.signal)
          :{complete:false,valid:false,findings:[{code:'runtime.response.operation.unchecked',message:'The forwarded response has no captured operation owner',severity:'warning',kind:'unsupported',subject:'response-body',pointer:''}]};
        if(cancellation.signal.aborted||reply.destroyed)return;
        if(!input.upstream&&selected._tag==='Right'&&result.validations.input.length===0&&nativeChecks.get(prismRequest)?.valid===true&&
            nativeSecurityChecks.get(prismRequest)?.valid===true&&(!responseCheck.complete||!responseCheck.valid)){
          const finding=responseCheck.findings.find(finding=>finding.severity==='error')??responseCheck.findings[0];
          const source=sourceLocation(finding?.source)??native.operationSource(selected.right.path,selected.right.method);
          throw new SourceError(
            responseCheck.complete?'mock.sample.invalid':'mock.sample.unchecked',
            'The generated response has no complete valid witness under the original captured contract'+
            (finding?': '+finding.code:''),source.range,'unsupported',source);
        }
        const violations = [...result.validations.input.map(value => violation(value, 'request')),...notes,
          ...nativeDiagnostics(responseCheck,'error',true).map(value=>violation(value,'response')),
          ...nativeDiagnostics(responseCheck,'warning',true).map(value=>violation(value,'response'))];
        reply.setHeader('busyapi-response-validation-complete',String(responseCheck.complete));
        if (violations.length) reply.setHeader('sl-violations', violationHeader(violations));
        // Preserve the established proxy error policy for malformed applicable
        // JSON. Native diagnostics still describe the actual upstream content.
        if(input.upstream&&mediaType&&(mediaType==='application/json'||mediaType.endsWith('+json'))&&
            responseCheck.findings.some(finding=>finding.subject==='response-body'&&finding.code==='runtime.body.syntax')){
          reply.removeHeader('content-length');
          reply.setHeader('content-type','application/problem+json');
          send(reply,500,JSON.stringify({title:'The upstream response is not valid JSON',status:500,
            upstreamStatus:result.output.statusCode,complete:responseCheck.complete,valid:false,
            receivedBytes:Buffer.byteLength(payload??''),findings:responseCheck.findings}));
          return;
        }
        process.stderr.write(`${JSON.stringify({ event: 'request', method: request.method,
          path: url.pathname, status: result.output.statusCode, violations: violations.length,
          nativeResponseValidation:{complete:responseCheck.complete,valid:responseCheck.valid} })}\n`);
        send(reply, result.output.statusCode, payload);
      } catch (error) {
        if(reply.destroyed||reply.writableEnded)return;
        if(reply.headersSent){reply.destroy(error instanceof Error?error:undefined);return;}
        const unsupported=error instanceof SourceError&&(error.kind==='unsupported'||error.code.startsWith('limit.'));
        const status = unsupported?501:typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 500;
        reply.removeHeader('content-length');
        reply.setHeader('busyapi-response-validation-complete','false');
        reply.setHeader('content-type', 'application/problem+json');
        send(reply, status, JSON.stringify({ title: 'Mock request failed', status, detail: String(error),complete:false,
          ...(error instanceof SourceError?{findings:[{code:error.code,message:error.message,kind:error.kind,source:error.source,severity:unsupported?'warning':'error'}]}:{}) }));
      }
    });
    const methods=new MockMethodTransport(server,projected.operations.some(operation=>operation.customMethod));
    const tunnels=new MockConnectTransport(server,native,methods,input.tunnels,event=>write({version:1,snapshot:input.snapshot,...event}));
    let closing = false;
    const close = async (signal: string): Promise<void> => {
      if (closing) return;
      closing = true;
      methods.close();
      tunnels.close();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      await native.close();
      write({ version: 1, event: 'stopped', signal, snapshot: input.snapshot });
      process.exitCode = 0;
    };
    process.once('SIGINT', () => void close('SIGINT'));
    process.once('SIGTERM', () => void close('SIGTERM'));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(input.port ?? 0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('mock listener has no TCP address');
    listening=true;
    write({protocol,cohortIdentity:native.runtimeIdentity,event:'ready',snapshot: input.snapshot, tool: 'Prism',
      toolVersion: '5.15.11', adapter: 'in-memory-http-spec-7.1.0', host: '127.0.0.1',
      port: address.port, operations: operations.length, nativeValidation:native.identity,
      nativeResponseValidation:native.responseIdentity,nativeParameterValidation:native.parameterIdentity,nativeSecurityValidation:native.securityIdentity,
      nativeTunnels:mockTunnelProducer,nativeGeneration:native.generationIdentity,nativeOperationRouting:native.methodIdentity,upstreamForwarding: input.upstream !== undefined });
  } finally {
    if(!listening)await native.close();
  }
}

void main().catch(error => {
  const message = String(error);
  write({ version: 1, event: 'failed', error: message,...(error instanceof SourceError?{failure:{code:error.code,message:error.message,range:error.range,kind:error.kind,source:error.source}}:{}) });
  process.stderr.write(`BusyAPI mock failed: ${message}\n`);
  process.exitCode = 3;
});
