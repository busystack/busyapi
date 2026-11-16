import { escape } from './document';
import { FormSemantics } from './form_semantics';
import type { GraphScope, ReferenceGraph } from './reference_graph';
import type { MigrationIssue } from './migration_schema';
import type { SourceLocation } from './source_plan';
import { type MigrationMediaOccurrence } from './migration_media_objects';

export type MigrationEncodingOutput=Readonly<{
    context:ReferenceGraph;scope:GraphScope;occurrence:MigrationMediaOccurrence;
    fields:ReadonlyMap<string,unknown>;omitted:readonly string[];history:readonly SourceLocation[];
    inactiveResponse?:Readonly<{kind:'inactive-response-encoding';context:ReferenceGraph;
        occurrence:MigrationMediaOccurrence;encoding:GraphScope}>;
}>;

/** Original Media uses select applicability before final native membership.
 * This shares the existing form proof and never discovers a second inventory,
 * rewrites source, or repairs another rule's coordinates. */
export function compileMigrationEncodings(inventory:ReadonlyMap<ReferenceGraph,readonly MigrationMediaOccurrence[]>,
    from:string,to:string,issue:MigrationIssue):readonly MigrationEncodingOutput[] {
    const outputs:MigrationEncodingOutput[]=[];
    if(from===to)return Object.freeze(outputs);
    for(const [context,occurrences]of inventory){
        let forms:FormSemantics|undefined;
        const properties=(occurrence:MigrationMediaOccurrence)=>{
            if(!occurrence.schema)return {};
            forms??=new FormSemantics(context);
            return forms.shape(occurrence.schema.resource,occurrence.schema.pointer).properties??{};
        };
        for(const occurrence of occurrences){
            const scope=occurrence.definition;
            if(occurrence.use.family!==from)continue;
            const media=occurrence.mediaType.split(';')[0].trim().toLowerCase();
            const value=context.docs.get(scope.resource)!.dataNode(scope.pointer)?.value;
            if(!value?.encoding||typeof value.encoding!=='object')continue;
            const encoding=context.scopeAs(scope.resource,scope.pointer+'/encoding','encoding-map')!;
            // Older families ignore response Encoding. A concrete omission
            // retires only that application; independent targets stay live.
            if(occurrence.context.kind==='response'&&((from==='3.2')!==(to==='3.2'))&&
                (media.startsWith('multipart/')||media==='application/x-www-form-urlencoded')){
                if(to==='3.2'){
                    outputs.push(Object.freeze({context,scope,occurrence,fields:new Map(),omitted:Object.freeze(['encoding']),
                        history:Object.freeze([{resource:scope.resource,pointer:encoding.pointer}]),
                        inactiveResponse:Object.freeze({kind:'inactive-response-encoding' as const,context,occurrence,encoding})}));
                    continue;
                }
                const captured=properties(occurrence);
                for(const [name,raw]of Object.entries(value.encoding)){
                    if(name.startsWith('x-'))continue;
                    const rule=raw as Record<string,unknown>,shape=captured[name],types=shape?.types;
                    const array=types?.length===1&&types[0]==='array',part=array?shape?.items:shape;
                    const primitive=part?.types?.length===1&&['string','number','integer','boolean'].includes(part.types[0]);
                    const styled=['style','explode','allowReserved'].some(field=>Object.hasOwn(rule,field));
                    const activeHeaders=media.startsWith('multipart/')&&Object.keys((rule.headers as Record<string,unknown>|undefined)??{}).some(name=>name.toLowerCase()!=='content-type');
                    const defaultStyle=primitive&&(rule.style??'form')==='form'&&(rule.explode??true)===true&&
                        (media.startsWith('multipart/')||rule.allowReserved!==true)&&part?.defaultContentType==='text/plain';
                    const fields=Object.keys(rule).some(field=>!['style','explode','allowReserved','contentType','headers'].includes(field)&&!field.startsWith('x-'));
                    const unknown=styled&&!part?.types?.length||
                        (styled||activeHeaders||rule.contentType!==undefined)&&part?.defaultContentType===undefined;
                    if(unknown||activeHeaders||fields||styled&&!defaultStyle||!styled&&rule.contentType!==undefined&&rule.contentType!==part?.defaultContentType)
                        issue({...scope,pointer:scope.pointer+'/encoding/'+escape(name)},'migration.response.encoding',
                            unknown?'No captured part shape proves that this response encoding is redundant in the older target':
                            'This active response part encoding has no equivalent standard owner in the older target; older Media Type Objects ignore response encoding',unknown?'unavailable-proof':'target-representation');
                }
            }
            if(from!=='3.0'&&to!=='3.0'||occurrence.context.kind!=='request-body'||!media.startsWith('multipart/'))continue;
            // Forward omission needs no part-shape proof: these fields were
            // ignored for every original3.0 multipart request representation.
            const captured=from==='3.0'?undefined:properties(occurrence);
            for(const [name,rule]of Object.entries(value.encoding)){
                if(!rule||typeof rule!=='object')continue;
                const omitted=['style','explode','allowReserved'].filter(field=>Object.hasOwn(rule,field));
                if(!omitted.length)continue;
                const pointer=scope.pointer+'/encoding/'+escape(name),owner=context.scopeAs(scope.resource,pointer,'encoding')!;
                const fields=new Map<string,unknown>();
                if(from!=='3.0'){
                    // Other multipart media ignore style in both families.
                    if(media!=='multipart/form-data')continue;
                    const encoding=rule as Record<string,unknown>,shape=captured![name],types=shape?.types?.filter(type=>type!=='null');
                    const type=types?.length===1?types[0]:undefined;
                    const style=encoding.style??'form',explode=encoding.explode??(style==='form');
                    const repeated=type==='array'&&style==='form'&&explode===true&&shape?.items?.types?.every(type=>['string','integer','number','boolean','null'].includes(type));
                    if(type==='object'||type==='array'&&!repeated){
                        issue({...scope,pointer},'migration.encoding.multipart','OpenAPI 3.0 ignores multipart style fields and cannot represent this structured part serialization','target-representation');continue;
                    }
                    if(type===undefined){
                        issue({...scope,pointer},'migration.encoding.multipart-shape','The multipart field needs an unambiguous captured shape before a faithful content encoding can be planned','implementation');continue;
                    }
                    fields.set('contentType','text/plain');
                }
                outputs.push(Object.freeze({context,scope:owner,occurrence,fields,omitted:Object.freeze(omitted),history:Object.freeze([])}));
            }
        }
    }
    return Object.freeze(outputs);
}
