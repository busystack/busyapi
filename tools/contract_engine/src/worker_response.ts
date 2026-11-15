import {readFileSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
export const engineVersion = '0.1.0';
export const protocol = 2;
export const MAX = 64 * 1024 * 1024;
export const encode = (message: any) => {
    // TextEncoder owns this ArrayBuffer; pooled Buffer allocations cannot safely
    // be transferred. Serialize once in the worker, keeping the control loop free.
    const payload = new TextEncoder().encode(JSON.stringify({ protocol, ...message }));
    if (payload.byteLength > MAX)
        throw Object.assign(Error('Response exceeds the bounded IPC frame size'), { code: 'limit.response' });
    return payload;
};

// The packaged inventory owns the independently loaded first-party entries.
// This is startup/worker admission, not a semantic producer registry.
export const runtimeEntries=['engine.cjs','conversion-worker.cjs','policy-worker.cjs','mock-server.cjs'] as const;
export type RuntimeEntry=typeof runtimeEntries[number];
export type RuntimeCohort=Readonly<{identity:string;profile:'application'|'resource-package';files:Readonly<Partial<Record<RuntimeEntry,string>>>}>;
const cohortFailure=()=>Object.assign(Error('The packaged contract helper cohort is missing, changed or incompatible'),{code:'engine.assets.cohort'});
const digest=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
export function admitCohort(value:any):RuntimeCohort {
    if(!value||typeof value.identity!=='string'||!['application','resource-package'].includes(value.profile)||!value.files||typeof value.files!=='object'||Array.isArray(value.files)||
        Object.keys(value.files).length!==(value.profile==='application'?runtimeEntries.length:1))throw cohortFailure();
    const entries=value.profile==='application'?runtimeEntries:['engine.cjs'] as const;
    const files=Object.fromEntries(entries.map(name=>[name,value.files[name]])) as Partial<Record<RuntimeEntry,string>>;
    if(Object.values(files).some(hash=>typeof hash!=='string'||!/^[a-f0-9]{64}$/.test(hash))||value.identity!==digest(JSON.stringify({protocol,profile:value.profile,files})))throw cohortFailure();
    return Object.freeze({identity:value.identity,profile:value.profile,files:Object.freeze(files)});
}
export function verifyCohortScript(cohort:RuntimeCohort,name:RuntimeEntry,path:string):void {
    try{if(statSync(path).size>MAX||digest(readFileSync(path))!==cohort.files[name])throw cohortFailure();}
    catch{throw cohortFailure();}
}
export function installedCohort(directory:string):RuntimeCohort {
    try{
        const path=join(directory,'build.json');if(statSync(path).size>8*1024*1024)throw cohortFailure();
        const receipt=JSON.parse(readFileSync(path,'utf8'));
        if(receipt.version!==1||receipt.node!=='24.15.0'||JSON.stringify(receipt.runtimeEntrypoints)!==JSON.stringify(runtimeEntries))throw cohortFailure();
        const files={'engine.cjs':receipt.helperSha256,'conversion-worker.cjs':receipt.conversionHelperSha256,
            'policy-worker.cjs':receipt.policyHelperSha256,'mock-server.cjs':receipt.mockHelperSha256};
        const cohort=admitCohort({profile:'application',files,identity:digest(JSON.stringify({protocol,profile:'application',files}))});
        for(const name of runtimeEntries)verifyCohortScript(cohort,name,join(directory,name));
        return cohort;
    }catch{throw cohortFailure();}
}
